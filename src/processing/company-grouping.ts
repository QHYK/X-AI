import { createHash } from 'node:crypto';
import type { Pool } from 'pg';
import { z } from 'zod';
import { productionPrompt } from '../lib/prompts/runtime.js';
import { createLlmClient, resolveStageLlmModel, resolveStageLlmProvider } from './llm-client.js';
import { resolveStageLlmRuntimeConfig } from './stage-llm-runtime-config.js';

export type CompanyCandidate = {
  id: string;
  title: string;
  summary: string;
  entities: string[];
  source: string;
  url: string | null;
};

const Group = z
  .object({
    company: z.string().trim().min(1),
    hint: z.string().trim().min(1),
    summary: z.string().trim().min(1),
    member_ids: z.array(z.uuid()).min(2),
  })
  .strict();
export const CompanyGroupingOutput = z.object({ groups: z.array(Group) }).strict();
export type CompanyGroupingOutput = z.infer<typeof CompanyGroupingOutput>;

const outputSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['groups'],
  properties: {
    groups: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['company', 'hint', 'summary', 'member_ids'],
        properties: {
          company: { type: 'string' },
          hint: { type: 'string' },
          summary: { type: 'string' },
          member_ids: { type: 'array', items: { type: 'string' } },
        },
      },
    },
  },
} as const;

export function validateCompanyGroups(
  output: CompanyGroupingOutput,
  candidates: CompanyCandidate[],
) {
  const eligible = new Set(candidates.map((candidate) => candidate.id));
  const assigned = new Set<string>();
  for (const group of output.groups) {
    const members = new Set(group.member_ids);
    if (members.size < 2 || members.size !== group.member_ids.length)
      throw new Error('Company Group requires at least two unique members.');
    for (const id of members) {
      if (!eligible.has(id)) throw new Error(`Unknown Company candidate ID: ${id}`);
      if (assigned.has(id)) throw new Error(`Company candidate assigned twice: ${id}`);
      assigned.add(id);
    }
  }
  return output;
}

export async function loadCompanyCandidates(pool: Pick<Pool, 'query'>, dailyDate: string) {
  const result = await pool.query<{
    id: string;
    title: string;
    summary: string | null;
    entities: string[] | null;
    source: string;
    url: string | null;
  }>(
    `
    select pc.id, ra.title, pc.summary, pc.entities, s.name as source, ra.url
    from processed_contents pc
    join raw_articles ra on ra.id=pc.raw_article_id
    join sources s on s.id=ra.source_id
    where pc.daily_date=$1::date and pc.routing='digest' and pc.category='Company'
      and ra.stage1_status='selected'
    order by pc.created_at, pc.id`,
    [dailyDate],
  );
  return result.rows.map((row): CompanyCandidate => ({
    ...row,
    summary: row.summary ?? '',
    entities: row.entities ?? [],
  }));
}

export type CompanyGroupingResult = {
  candidates: CompanyCandidate[];
  groups: CompanyGroupingOutput['groups'];
  inputHash: string;
  promptVersion: string | null;
  model: string | null;
  requests: number;
  inputTokens: number;
  outputTokens: number;
  durationMs: number;
  error: string | null;
};

/** Event Merge has already committed when this independent request is made. */
export async function runCompanyGrouping(
  pool: Pool,
  dailyDate: string,
): Promise<CompanyGroupingResult> {
  const started = Date.now();
  const candidates = await loadCompanyCandidates(pool, dailyDate);
  const inputHash = createHash('sha256').update(JSON.stringify(candidates)).digest('hex');
  const result: CompanyGroupingResult = {
    candidates,
    groups: [],
    inputHash,
    promptVersion: null,
    model: null,
    requests: 0,
    inputTokens: 0,
    outputTokens: 0,
    durationMs: 0,
    error: null,
  };
  if (candidates.length < 2) return result;
  let client: ReturnType<typeof createLlmClient> | null = null;
  try {
    const provider = resolveStageLlmProvider('stage2');
    const model = resolveStageLlmModel('stage2');
    result.model = model;
    const prompt = await productionPrompt(
      'daily.stage2.company_grouping',
      JSON.stringify({ candidates }),
    );
    result.promptVersion = prompt.versionId;
    const config = resolveStageLlmRuntimeConfig('stage2');
    client = createLlmClient({ provider, timeoutMs: config.timeoutMs, maxRetries: 0 });
    result.requests = 1;
    const response = await client.responses.create({
      model,
      ...(prompt.instructions ? { instructions: prompt.instructions } : {}),
      input: [{ role: 'user', content: [{ type: 'input_text', text: prompt.input }] }],
      max_output_tokens: 8_000,
      store: false,
      text: {
        format: {
          type: 'json_schema',
          name: 'company_digest_grouping',
          strict: true,
          schema: outputSchema,
        },
      },
    });
    result.inputTokens = response.usage?.input_tokens ?? 0;
    result.outputTokens = response.usage?.output_tokens ?? 0;
    if (response.finish_reason !== 'stop') throw new Error('Incomplete Company Grouping response.');
    const parsed = CompanyGroupingOutput.parse(JSON.parse(response.output_text));
    result.groups = validateCompanyGroups(parsed, candidates).groups;
  } catch (error) {
    result.error = error instanceof Error ? error.message : String(error);
  } finally {
    result.durationMs = Date.now() - started;
    await client?.close();
  }
  return result;
}

/** Each attempt creates a new snapshot; published snapshots remain intact until Stage 4 switches visibility. */
export async function saveCompanyGroupingSnapshot(
  pool: Pool,
  dailyDate: string,
  stage2RunId: string | null,
  result: CompanyGroupingResult,
) {
  const client = await pool.connect();
  try {
    await client.query('begin');
    const saved = await client.query<{ id: string }>(
      `
      insert into company_group_snapshots (daily_date,stage2_run_id,input_hash,grouping_status)
      values ($1::date,$2::uuid,$3,$4) returning id`,
      [dailyDate, stage2RunId, result.inputHash, result.error ? 'failed' : 'success'],
    );
    const snapshotId = saved.rows[0]!.id;
    if (!result.error)
      for (const group of result.groups) {
        const inserted = await client.query<{ id: string }>(
          `
        insert into company_groups (snapshot_id,company,hint,ranking_summary)
        values ($1::uuid,$2,$3,$4) returning id`,
          [snapshotId, group.company, group.hint, group.summary],
        );
        await client.query(
          `
        insert into company_group_items (company_group_id,processed_content_id)
        select $1::uuid, unnest($2::uuid[])`,
          [inserted.rows[0]!.id, group.member_ids],
        );
      }
    await client.query('commit');
    return snapshotId;
  } catch (error) {
    await client.query('rollback');
    throw error;
  } finally {
    client.release();
  }
}
