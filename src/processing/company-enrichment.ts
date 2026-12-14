import { createHash } from 'node:crypto';
import type { Pool } from 'pg';
import { z } from 'zod';
import { productionPrompt } from '../lib/prompts/runtime.js';
import { createLlmClient, resolveStageLlmModel, resolveStageLlmProvider } from './llm-client.js';
import { resolveStageLlmRuntimeConfig } from './stage-llm-runtime-config.js';

const Content = z
  .object({
    title: z.string().trim().min(1),
    title_zh: z.string().trim().min(1),
    summary: z.string().trim().min(1),
    summary_zh: z.string().trim().min(1),
  })
  .strict();
const outputSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['title', 'title_zh', 'summary', 'summary_zh'],
  properties: {
    title: { type: 'string' },
    title_zh: { type: 'string' },
    summary: { type: 'string' },
    summary_zh: { type: 'string' },
  },
} as const;

type Member = {
  id: string;
  title: string;
  summary: string | null;
  source: string;
  routing: string;
  category: string;
  daily_date: string;
  stage1_status: string;
};
type GroupRow = {
  id: string;
  company: string;
  hint: string;
  ai_rank: number | null;
  title: string | null;
  title_zh: string | null;
  summary: string | null;
  summary_zh: string | null;
  content_input_hash: string | null;
  prompt_version_id: string | null;
};
export type CompanyEnrichmentResult = {
  snapshotId: string | null;
  groups: number;
  published: number;
  fallback: number;
  reused: number;
  requests: number;
  inputTokens: number;
  outputTokens: number;
  durationMs: number;
  promptVersion: string | null;
  errors: string[];
};

/** Each Group can fail independently. The snapshot switch is one final transaction. */
export async function enrichCompanyGroups(
  pool: Pool,
  dailyDate: string,
): Promise<CompanyEnrichmentResult> {
  const started = Date.now();
  const result: CompanyEnrichmentResult = {
    snapshotId: null,
    groups: 0,
    published: 0,
    fallback: 0,
    reused: 0,
    requests: 0,
    inputTokens: 0,
    outputTokens: 0,
    durationMs: 0,
    promptVersion: null,
    errors: [],
  };
  const latestRun = await pool.query<{ id: string }>(
    `
    select id from pipeline_runs where daily_date=$1::date and step='stage2'
    order by started_at desc,id desc limit 1`,
    [dailyDate],
  );
  if (!latestRun.rows[0]) return result;
  const snapshots = await pool.query<{ id: string; publication_status: string }>(
    `
    select id,publication_status from company_group_snapshots
    where daily_date=$1::date and stage2_run_id=$2::uuid
    order by created_at desc,id desc limit 1`,
    [dailyDate, latestRun.rows[0].id],
  );
  const snapshot = snapshots.rows[0];
  if (!snapshot) return result;
  result.snapshotId = snapshot.id;
  const groups = await pool.query<GroupRow>(
    `
    select id,company,hint,ai_rank,title,title_zh,summary,summary_zh,
           content_input_hash,prompt_version_id
    from company_groups where snapshot_id=$1::uuid order by ai_rank nulls last,id`,
    [snapshot.id],
  );
  const outcomes = new Map<string, 'published' | 'fallback'>();
  let client: ReturnType<typeof createLlmClient> | null = null;
  try {
    for (const group of groups.rows) {
      if (group.ai_rank === null) continue;
      result.groups++;
      try {
        const members = await pool.query<Member>(
          `
          select pc.id,ra.title,pc.summary,s.name as source,pc.routing,pc.category,
                 pc.daily_date::text,ra.stage1_status
          from company_group_items gi
          join processed_contents pc on pc.id=gi.processed_content_id
          join raw_articles ra on ra.id=pc.raw_article_id
          join sources s on s.id=ra.source_id
          where gi.company_group_id=$1::uuid and gi.active
          order by pc.created_at,pc.id`,
          [group.id],
        );
        const valid =
          members.rows.length >= 2 &&
          members.rows.every(
            (member) =>
              member.daily_date === dailyDate &&
              member.routing === 'digest' &&
              member.category === 'Company' &&
              member.stage1_status === 'selected',
          );
        if (!valid) throw new Error('Company Group membership changed after ranking.');
        const input = {
          company: group.company,
          hint: group.hint,
          members: members.rows.map(({ id, title, summary, source }) => ({
            id,
            title,
            summary: summary ?? '',
            source,
          })),
        };
        const hash = createHash('sha256').update(JSON.stringify(input)).digest('hex');
        const prompt = await productionPrompt(
          'daily.stage4.company_group_enrichment',
          JSON.stringify(input),
        );
        result.promptVersion = prompt.versionId;
        if (
          group.content_input_hash === hash &&
          group.prompt_version_id === prompt.versionId &&
          group.title &&
          group.title_zh &&
          group.summary &&
          group.summary_zh
        ) {
          result.reused++;
          outcomes.set(group.id, 'published');
          continue;
        }
        const provider = resolveStageLlmProvider('stage4');
        const model = resolveStageLlmModel('stage4');
        const config = resolveStageLlmRuntimeConfig('stage4');
        client ??= createLlmClient({ provider, timeoutMs: config.timeoutMs, maxRetries: 0 });
        result.requests++;
        const response = await client.responses.create({
          model,
          ...(prompt.instructions ? { instructions: prompt.instructions } : {}),
          input: [{ role: 'user', content: [{ type: 'input_text', text: prompt.input }] }],
          max_output_tokens: 2_000,
          store: false,
          text: {
            format: {
              type: 'json_schema',
              name: 'company_digest_enrichment',
              strict: true,
              schema: outputSchema,
            },
          },
        });
        result.inputTokens += response.usage?.input_tokens ?? 0;
        result.outputTokens += response.usage?.output_tokens ?? 0;
        if (response.finish_reason !== 'stop')
          throw new Error('Incomplete Company Group enrichment.');
        const content = Content.parse(JSON.parse(response.output_text));
        await pool.query(
          `update company_groups set title=$2,title_zh=$3,summary=$4,summary_zh=$5,
          content_input_hash=$6,prompt_version_id=$7::uuid,updated_at=now()
          where id=$1::uuid and snapshot_id=$8::uuid`,
          [
            group.id,
            content.title,
            content.title_zh,
            content.summary,
            content.summary_zh,
            hash,
            prompt.versionId,
            snapshot.id,
          ],
        );
        outcomes.set(group.id, 'published');
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        result.errors.push(`${group.id}: ${message}`);
        outcomes.set(group.id, 'fallback');
      }
    }
  } finally {
    await client?.close();
  }
  const transaction = await pool.connect();
  try {
    await transaction.query('begin');
    await transaction.query(
      `select id from company_group_snapshots where daily_date=$1::date for update`,
      [dailyDate],
    );
    const newest = await transaction.query<{ id: string }>(
      `
      select s.id from company_group_snapshots s join pipeline_runs p on p.id=s.stage2_run_id
      where s.daily_date=$1::date order by p.started_at desc,p.id desc,s.created_at desc,s.id desc limit 1`,
      [dailyDate],
    );
    if (newest.rows[0]?.id !== snapshot.id)
      throw new Error('Company Group snapshot changed before publication.');
    await transaction.query(
      `update company_group_snapshots set publication_status='archived',updated_at=now()
      where daily_date=$1::date and publication_status='published'`,
      [dailyDate],
    );
    for (const [id, status] of outcomes) {
      await transaction.query(
        `update company_groups set publication_status=$2,updated_at=now()
        where id=$1::uuid and snapshot_id=$3::uuid`,
        [id, status, snapshot.id],
      );
      result[status]++;
    }
    await transaction.query(
      `update company_group_snapshots set publication_status='published',updated_at=now()
      where id=$1::uuid`,
      [snapshot.id],
    );
    await transaction.query('commit');
  } catch (error) {
    await transaction.query('rollback');
    throw error;
  } finally {
    transaction.release();
    result.durationMs = Date.now() - started;
  }
  return result;
}
