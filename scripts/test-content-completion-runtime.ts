import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Pool } from 'pg';
import {
  countCompletionCandidates,
  isBloombergMediaCompletionUrl,
  loadCompletionCandidates,
  summarizeCompletionResults,
  type ContentCompletionResult,
} from '../src/processing/content-completion.js';
import {
  contentCompletionRunDir,
  contentCompletionPipelineMetrics,
  writeContentCompletionRuntime,
  type ContentCompletionRuntimeArtifact,
} from '../src/processing/content-completion-runtime.js';
import {
  formatContentCompletionRatio,
  formatCompletionSuccessRate,
  formatCompletionAverageLength,
  loadContentCompletionRuntimeByDate,
} from '../src/lib/dashboard.js';

type CapturedQuery = { text: string; values: unknown[] | undefined };
type Check = { name: string; passed: boolean; detail?: unknown };

const checks: Check[] = [];
const countQueries: CapturedQuery[] = [];
let countCall = 0;
const countQueryable = createQueryable(async (text, values) => {
  countQueries.push({ text, values });
  countCall += 1;
  return {
    rows: Array.from({ length: countCall === 1 ? 12 : 9 }, (_, i) => ({
      id: String(i),
      url: 'https://example.test/news',
    })),
  };
});
const completionOptions = {
  sourceNames: ['Example Source'],
  limit: 2,
  perSourceLimit: 1,
};
const candidateCount = await countCompletionCandidates(countQueryable, completionOptions);
const remainingCount = await countCompletionCandidates(countQueryable, completionOptions);
checks.push({
  name: 'candidate and remaining counts share eligibility and ignore selection limits',
  passed:
    candidateCount === 12 &&
    remainingCount === 9 &&
    countQueries.length === 2 &&
    countQueries[0]?.text === countQueries[1]?.text &&
    JSON.stringify(countQueries[0]?.values) === JSON.stringify(countQueries[1]?.values) &&
    !countQueries[0]?.text.includes('source_rank') &&
    !countQueries[0]?.text.includes('limit $'),
  detail: countQueries,
});

const selectionQueries: CapturedQuery[] = [];
const selectedRows = [completionCandidate('a1'), completionCandidate('a2')];
const selectionQueryable = createQueryable(async (text, values) => {
  selectionQueries.push({ text, values });
  return { rows: selectedRows };
});
const selected = await loadCompletionCandidates(selectionQueryable, completionOptions);
checks.push({
  name: 'selected count is constrained by per-source limit and total limit',
  passed:
    selected.length === 2 &&
    selectionQueries[1]?.text.includes('source_rank <= $5') === true &&
    !selectionQueries[1]?.text.includes('full_content_text') &&
    selectionQueries[1]?.text.includes('limit $6') === true &&
    selectionQueries[1]?.values?.[4] === 1 &&
    selectionQueries[1]?.values?.[5] === 2,
  detail: selectionQueries[1],
});

const resultCounts = summarizeCompletionResults([
  completionResult('success'),
  completionResult('success'),
  completionResult('failed'),
  completionResult('skipped'),
]);
checks.push({
  name: 'success, failed, and skipped results are counted from real statuses',
  passed:
    resultCounts.successCount === 2 &&
    resultCounts.failedCount === 1 &&
    resultCounts.skippedCount === 1,
  detail: resultCounts,
});

const rootDir = await mkdtemp(join(tmpdir(), 'x-ai-content-completion-test-'));
try {
  await writeFixture(rootDir, '2026-08-24T02:00:00.000Z', {
    selected_count: 2,
    success_count: 1,
    remaining_count: 10,
  });
  await writeFixture(rootDir, '2026-08-24T08:00:00.000Z', {
    selected_count: 3,
    success_count: 2,
    remaining_count: 8,
  });

  const dashboardMetrics = await loadContentCompletionRuntimeByDate(
    rootDir,
    new Set(['2026-08-24', '2026-08-23']),
  );
  const latest = dashboardMetrics.get('2026-08-24');
  if (!latest) throw new Error('Missing fixture');
  checks.push({
    name: 'Historical missing average is unknown',
    passed: formatCompletionAverageLength(latest) === '—',
  });
  checks.push({
    name: 'Missing attempted_count cannot infer a success rate',
    passed: formatCompletionSuccessRate({ ...latest, attemptedCount: undefined }) === '—',
  });
  checks.push({
    name: 'Zero attempts and zero successes have no rate/average',
    passed:
      formatCompletionSuccessRate({ ...latest, attemptedCount: 0 }) === '—' &&
      formatCompletionAverageLength({ ...latest, successCount: 0, averageContentLength: 0 }) ===
        '—',
  });
  checks.push({
    name: 'New metrics format explicit persisted averages and processed denominator',
    passed:
      formatCompletionSuccessRate({ ...latest, attemptedCount: 4, successCount: 2 }) === '50.0%' &&
      formatCompletionAverageLength({ ...latest, successCount: 2, averageContentLength: 1250 }) ===
        '1,250 chars',
  });

  checks.push({
    name: 'Dashboard reads the latest Content Completion runtime for the date',
    passed:
      latest?.selectedCount === 3 &&
      latest.successCount === 2 &&
      latest.remainingCount === 8 &&
      formatContentCompletionRatio(latest) === '2 / 3',
    detail: latest,
  });
  checks.push({
    name: 'Dashboard renders N/A when the date has no Completion runtime',
    passed:
      dashboardMetrics.get('2026-08-23') === undefined &&
      formatContentCompletionRatio(null) === 'N/A',
  });
} finally {
  await rm(rootDir, { recursive: true, force: true });
}

const failures = checks.filter((check) => !check.passed);
console.log(JSON.stringify({ success: failures.length === 0, checks }, null, 2));
if (failures.length > 0) {
  process.exitCode = 1;
}

function createQueryable(
  handler: (text: string, values?: unknown[]) => Promise<{ rows: unknown[] }>,
): Pick<Pool, 'query'> {
  return { query: handler as Pick<Pool, 'query'>['query'] };
}

function completionCandidate(id: string) {
  return {
    id,
    sourceName: 'Example Source',
    sourceCategory: 'Technology',
    sourceType: 'rss',
    title: `Article ${id}`,
    url: `https://example.com/${id}`,
    contentText: null,
  };
}

function completionResult(status: ContentCompletionResult['status']): ContentCompletionResult {
  return {
    rawArticleId: status,
    sourceName: 'Example Source',
    title: status,
    url: 'https://example.com/article',
    status,
    contentType: status === 'success' ? 'article_body' : null,
    originalLength: 0,
    rawLength: status === 'skipped' ? null : 1200,
    contentLength: status === 'success' ? 1000 : null,
    fullContentLength: null,
    requestCount: status === 'skipped' ? 0 : 1,
    retryCount: 0,
    rateLimitedCount: 0,
    timeoutCount: 0,
    error: status === 'failed' ? 'fetch failed' : null,
    rawMarkdown: null,
    pool: 'A',
  };
}

async function writeFixture(
  rootDir: string,
  startedAt: string,
  metrics: Pick<
    ContentCompletionRuntimeArtifact,
    'selected_count' | 'success_count' | 'remaining_count'
  >,
): Promise<void> {
  const started = new Date(startedAt);
  const runDir = contentCompletionRunDir(started, rootDir);
  const artifact: ContentCompletionRuntimeArtifact = {
    status: 'success',
    started_at: startedAt,
    finished_at: new Date(started.getTime() + 10_000).toISOString(),
    daily_date: '2026-08-24',
    scope_start_at: '2026-08-23T00:30:00.000Z',
    scope_end_at: '2026-08-24T00:30:00.000Z',
    duration_ms: 10_000,
    candidate_count: 12,
    selected_count: metrics.selected_count,
    success_count: metrics.success_count,
    failed_count: 1,
    skipped_count: 0,
    unusable_count: 0,
    remaining_count: metrics.remaining_count,
    input_count: metrics.selected_count,
    attempted_count: metrics.selected_count,
    firecrawl_request_count: metrics.selected_count,
    retry_count: 0,
    average_content_length: null,
    content_type_distribution: { article_body: metrics.success_count ?? 0 },
    raw_length: 1000,
    content_text_length: 800,
    full_content_text_length: 0,
    pool_metrics: null,
    limit: 50,
    per_source_limit: 10,
    error: null,
  };
  const durable = contentCompletionPipelineMetrics(artifact);
  checks.push({
    name: 'Runtime and pipeline_runs share the same completion statistics',
    passed:
      durable.firecrawl_request_count === artifact.firecrawl_request_count &&
      durable.success_count === artifact.success_count &&
      durable.average_content_length === artifact.average_content_length &&
      durable.unusable_count === artifact.unusable_count,
  });
  await writeContentCompletionRuntime(runDir, artifact);
}

// Real observed media paths; hostname/path parsing must not inspect source names or URL query text.
for (const url of [
  'https://www.bloomberg.com/news/audio/2026-10-28/stock-movers-alphabet-microsoft-fedex-podcast',
  'https://www.bloomberg.com/news/videos/2026-11-14/-digital-spacex-catches-starship-in-novel-landing',
  'https://bloomberg.com/news/audio/test?utm_source=rss',
  'https://WWW.BLOOMBERG.COM/news/videos/test?foo=bar',
  'https://media.bloomberg.com/news/audio/test',
])
  assert.equal(isBloombergMediaCompletionUrl(url), true, url);
for (const url of [
  'https://www.bloomberg.com/news/articles/2026-11-01/story',
  'https://www.bloomberg.com/opinion/articles/2026-11-12/jensen-huang-resigns-he-failed-nvidia-long-before-his-affair',
  'https://www.bloomberg.com/news/newsletters/2026-11-04/markets-spike',
  'https://www.bloomberg.com/news/live-blog/2026-11-02/apple-earnings',
  'https://www.bloomberg.com/graphics/2026-opinion-the-coolest-thing-in-climate-tech',
  'https://www.bloomberg.com/news/features/story',
  'https://www.bloomberg.com/letters/2026-11-16/story',
  'https://example.com/news/audio/test',
  'https://notbloomberg.com/news/videos/test',
  'https://bloomberg.com.evil.test/news/audio/test',
  'https://bloomberg.com/news/articles/test?next=/news/audio/test',
  'https://bloomberg.com/news/audio-book/test',
  'https://bloomberg.com/news/videos',
  '/news/audio/test',
  'invalid URL',
])
  assert.equal(isBloombergMediaCompletionUrl(url), false, url);
const beforeLimit = [
  {
    id: 'audio',
    sourceName: 'Unrelated aggregator',
    sourceId: 'a',
    url: 'https://bloomberg.com/news/audio/test',
    contentText: 'RSS unchanged',
  },
  {
    id: 'news',
    sourceName: 'Unrelated aggregator',
    sourceId: 'a',
    url: 'https://bloomberg.com/news/articles/test',
    contentText: 'RSS news',
  },
  {
    id: 'video',
    sourceName: 'Bloomberg',
    sourceId: 'b',
    url: 'https://bloomberg.com/news/videos/test',
    contentText: 'RSS unchanged',
  },
  {
    id: 'opinion',
    sourceName: 'Bloomberg',
    sourceId: 'b',
    url: 'https://bloomberg.com/opinion/articles/test',
    contentText: 'RSS opinion',
  },
];
const preserved = structuredClone(beforeLimit);
const slotsDb = createQueryable(async (sql, parameters) => {
  if (sql.includes('select ra.id, ra.url')) return { rows: beforeLimit };
  assert.ok(sql.includes('and ra.id = any($7::uuid[])'));
  assert.ok(sql.indexOf('and ra.id = any($7::uuid[])') < sql.indexOf('where source_rank <= $5'));
  assert.deepEqual(parameters?.[6], ['news', 'opinion']);
  // Apply the SQL allowlist before simulating row_number()/source and total limits.
  const allowed = beforeLimit.filter((r) => (parameters?.[6] as string[]).includes(r.id));
  const sourceCounts = new Map<string, number>();
  return {
    rows: allowed
      .filter((r) => {
        const rank = (sourceCounts.get(r.sourceId) ?? 0) + 1;
        sourceCounts.set(r.sourceId, rank);
        return rank <= Number(parameters?.[4]);
      })
      .slice(0, Number(parameters?.[5])),
  };
});
assert.equal(await countCompletionCandidates(slotsDb), 2);
assert.deepEqual(
  (await loadCompletionCandidates(slotsDb, { limit: 2, perSourceLimit: 1 })).map((r) => r.id),
  ['news', 'opinion'],
);
assert.deepEqual(
  beforeLimit,
  preserved,
  'Eligibility must never mutate RSS content or mark an article ignored/failed.',
);
let allExcludedQueries = 0;
const excludedDb = createQueryable(async () => {
  allExcludedQueries++;
  return { rows: [beforeLimit[0]] };
});
assert.deepEqual(await loadCompletionCandidates(excludedDb, { limit: 1 }), []);
assert.equal(
  allExcludedQueries,
  1,
  'No limited selection or paid work for an entirely excluded cohort.',
);
console.log(
  'PASS Bloomberg standard URL boundaries, invalid/non-Bloomberg preservation, source-name independence and exclusion before both limits.',
);
