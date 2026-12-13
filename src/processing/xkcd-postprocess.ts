import type { Pool } from 'pg';
import { z } from 'zod';
import {
  databasePromptBinder,
  productionPrompt,
  withPromptBindings,
} from '../lib/prompts/runtime.js';
import { createLlmClient, resolveLlmConfig, resolveLlmModel } from './llm-client.js';
import { fetchExplainXkcd } from './explain-xkcd.js';
import { httpImageUrl, xkcdComicNumber } from './xkcd-source.js';

const OutputSchema = z
  .object({
    title_text_zh: z.string().trim().min(1),
    summary: z.string().trim().min(1),
    summary_zh: z.string().trim().min(1),
  })
  .strict();
export type XkcdExplanation = z.infer<typeof OutputSchema>;

type Candidate = {
  id: string;
  raw_id: string;
  title: string;
  url: string | null;
  image_url: string | null;
  summary: string | null;
  summary_zh: string | null;
  metadata: Record<string, unknown> | null;
};

export type XkcdPostprocessResult = {
  candidates: number;
  success: number;
  reused: number;
  failed: number;
  requests: number;
  input_tokens: number;
  output_tokens: number;
  duration_ms: number;
  items: Array<{ id: string; status: 'success' | 'reused' | 'failed'; error?: string }>;
};

export function parseXkcdExplanation(text: string): XkcdExplanation {
  return OutputSchema.parse(JSON.parse(text));
}

export async function enrichDailyXkcd(
  pool: Pool,
  dailyDate: string,
  dependencies: {
    wiki?: typeof fetchExplainXkcd;
    llm?: typeof createLlmClient;
    prompt?: (
      rawId: string,
      input: string,
    ) => Promise<{
      versionId: string;
      instructions?: string;
      input: string;
    }>;
  } = {},
): Promise<XkcdPostprocessResult> {
  const result: XkcdPostprocessResult = {
    candidates: 0,
    success: 0,
    reused: 0,
    failed: 0,
    requests: 0,
    input_tokens: 0,
    output_tokens: 0,
    duration_ms: 0,
    items: [],
  };
  const candidates = await pool.query<Candidate>(
    `select pc.id, pc.summary, pc.summary_zh, ra.id as raw_id, ra.title, ra.url, ra.image_url, ra.metadata
     from processed_contents pc
     join raw_articles ra on ra.id=pc.raw_article_id
     join sources s on s.id=ra.source_id
     where pc.daily_date=$1::date and pc.routing='inspiration' and s.name='xkcd'
     order by pc.created_at, pc.id`,
    [dailyDate],
  );
  result.candidates = candidates.rows.length;
  if (!result.candidates) return result;
  // A dedicated model setting cannot change the Stage 1–4 model configuration.
  const model = process.env.XKCD_VISION_MODEL?.trim() || resolveLlmModel(undefined, 'codex');
  let client: ReturnType<typeof createLlmClient> | null = null;
  try {
    for (const item of candidates.rows) {
      const started = Date.now();
      try {
        const data = item.metadata?.xkcd;
        const xkcd =
          data && typeof data === 'object' && !Array.isArray(data)
            ? (data as Record<string, unknown>)
            : {};
        const previous = xkcd.enrichment;
        if (
          item.summary &&
          item.summary_zh &&
          previous &&
          typeof previous === 'object' &&
          (previous as Record<string, unknown>).status === 'success'
        ) {
          result.reused++;
          result.items.push({ id: item.id, status: 'reused' });
          continue;
        }
        const number = xkcdComicNumber(item.url);
        const image = item.image_url ? httpImageUrl(item.image_url) : null;
        if (!number || !image) throw new Error('Comic number or image unavailable');
        const titleText = typeof xkcd.title_text === 'string' ? xkcd.title_text.trim() : '';
        if (!titleText) throw new Error('Original Title Text unavailable');
        const reference = await (dependencies.wiki ?? fetchExplainXkcd)(number);
        const input = JSON.stringify({
          comic_title: item.title,
          original_title_text: titleText,
          transcript: typeof xkcd.transcript === 'string' ? xkcd.transcript : null,
          explain_xkcd_reference: reference?.explanation ?? null,
          explain_xkcd_url: reference?.url ?? null,
        });
        const prompt = dependencies.prompt
          ? await dependencies.prompt(item.raw_id, input)
          : await withPromptBindings(pool, databasePromptBinder(pool, 'raw', item.raw_id), () =>
              productionPrompt('daily.postprocess.xkcd_enrichment', input),
            );
        const config = resolveLlmConfig({ provider: 'codex', model });
        client ??= (dependencies.llm ?? createLlmClient)({
          provider: 'codex',
          timeoutMs: 120_000,
          maxRetries: 0,
        });
        result.requests++;
        const response = await client.responses.create({
          model: config.model,
          instructions: prompt.instructions,
          input: [
            {
              role: 'user',
              content: [
                { type: 'input_text', text: prompt.input },
                { type: 'input_image', image_url: image },
              ],
            },
          ],
          max_output_tokens: 1200,
          text: {
            format: {
              type: 'json_schema',
              name: 'xkcd_explanation',
              strict: true,
              schema: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  title_text_zh: { type: 'string' },
                  summary: { type: 'string' },
                  summary_zh: { type: 'string' },
                },
                required: ['title_text_zh', 'summary', 'summary_zh'],
              },
            },
          },
        });
        result.input_tokens += response.usage?.input_tokens ?? 0;
        result.output_tokens += response.usage?.output_tokens ?? 0;
        if (response.finish_reason !== 'stop')
          throw new Error(`Incomplete model response: ${response.finish_reason}`);
        const output = parseXkcdExplanation(response.output_text);
        const connection = await pool.connect();
        try {
          await connection.query('begin');
          const updated = await connection.query(
            `update processed_contents set summary=$2, summary_zh=$3, updated_at=now()
             where id=$1::uuid and routing='inspiration' and daily_date=$4::date`,
            [item.id, output.summary, output.summary_zh, dailyDate],
          );
          if (updated.rowCount !== 1)
            throw new Error('Inspiration row changed before enrichment write');
          const enrichment = {
            status: 'success',
            title_text_zh: output.title_text_zh,
            reference_url: reference?.url ?? null,
            reference_license: reference ? 'CC BY-SA 3.0' : null,
            prompt_version: prompt.versionId,
            provider: config.provider,
            model: config.model,
            response_id: response.id,
          };
          await connection.query(
            `update raw_articles set metadata=coalesce(metadata, '{}'::jsonb) ||
             jsonb_build_object('xkcd', coalesce(metadata->'xkcd', '{}'::jsonb) ||
               jsonb_build_object('enrichment', $2::jsonb)) where id=$1::uuid`,
            [item.raw_id, JSON.stringify(enrichment)],
          );
          await connection.query('commit');
        } catch (error) {
          await connection.query('rollback');
          throw error;
        } finally {
          connection.release();
        }
        result.success++;
        result.items.push({ id: item.id, status: 'success' });
      } catch (error) {
        result.failed++;
        const message = error instanceof Error ? error.message : String(error);
        result.items.push({ id: item.id, status: 'failed', error: message.slice(0, 300) });
        console.error(`[xkcd postprocess] ${item.id}:`, error);
      } finally {
        result.duration_ms += Date.now() - started;
      }
    }
  } finally {
    await client?.close();
  }
  return result;
}
