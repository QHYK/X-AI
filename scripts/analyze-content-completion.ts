import {
  storedEvidence,
  qualityReport,
  textMetrics,
  type QualityEvidence,
} from './content-completion-quality.js';
import { extractFirecrawlContent } from '../src/processing/content-completion.js';
import type { Dirent } from 'node:fs';
/** Historical observations only. No production services, fetch clients or write SQL. */
import { readdir, readFile, mkdir, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Pool, type PoolClient } from 'pg';
import { loadPipelineEnvironment } from '../src/lib/pipeline-env.js';

type Source = { id: string; name: string; priority: string };
type Json = Record<string, unknown>;
export type Observation = {
  article: string;
  source: string;
  at: string;
  status: string;
  requests: number | null;
  error: string;
  origin: 'database' | 'runtime';
  quality?: QualityEvidence;
};
const object = (v: unknown): Json =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {};
const count = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null);
const iso = (v: unknown): string | null =>
  typeof v === 'string' && Number.isFinite(Date.parse(v)) ? new Date(v).toISOString() : null;

/** Final error attribution only: never label an unclassified provider/transport error as source failure. */
export function failureKind(status: string, error: string) {
  if (status === 'success') return 'success';
  if (/timeout|timed?\s*out|aborted|AbortError/i.test(error)) return 'timeout';
  if (/\b429\b|rate.?limit|too many requests/i.test(error)) return 'provider_rate_limit';
  if (/credit|quota|payment required|insufficient.*balance|exhausted.*(?:key|limit)/i.test(error))
    return 'provider_quota';
  if (/api.?key|unauthorized|Firecrawl HTTP 401/i.test(error)) return 'provider_auth';
  if (
    /Firecrawl HTTP 5\d\d|service unavailable|server_is_overloaded|internal server error/i.test(
      error,
    )
  )
    return 'provider_service';
  if (/completion_processing_failed/i.test(error)) return 'processing_or_persistence';
  if (status === 'unusable') return 'content_unusable';
  if (
    /do not support this site|unsupported (?:site|domain)|robots|paywall|captcha|access denied|blocked|page not found|website.*not.*accessible/i.test(
      error,
    )
  )
    return 'source_access_or_unsupported';
  return 'unknown_failure';
}

export function aggregate(sources: Source[], observations: Observation[], minimum = 10) {
  // One last observed article attempt. Never add retries as additional articles or sum DB/runtime duplicates.
  const latest = new Map<string, Observation>();
  for (const row of observations) {
    if (row.status === 'skipped') continue;
    const old = latest.get(row.article);
    if (!old || row.at > old.at || (row.at === old.at && row.origin === 'database'))
      latest.set(row.article, row);
  }
  return sources
    .map((source) => {
      const rows = [...latest.values()].filter((r) => r.source === source.id);
      const successes = rows.filter((r) => r.status === 'success').length;
      const failed = rows.filter((r) => ['failed', 'unusable'].includes(r.status)).length;
      const provider = rows.filter(
        (r) => r.status !== 'success' && failureKind(r.status, r.error).startsWith('provider_'),
      ).length;
      const unknownOutcome = rows.length - successes - failed;
      const known = rows.filter((r) => r.requests !== null);
      const reasons: Record<string, number> = {};
      for (const row of rows.filter((r) => r.status !== 'success')) {
        const reason = failureKind(row.status, row.error);
        reasons[reason] = (reasons[reason] ?? 0) + 1;
      }
      const history = observations.filter((r) => r.source === source.id && r.status !== 'skipped');
      const times = (values: Observation[]) =>
        values
          .map((r) => r.at)
          .sort()
          .at(-1) ?? null;
      const runtime = history.filter((r) => r.origin === 'runtime');
      return {
        sourceId: source.id,
        sourceName: source.name,
        priority: source.priority,
        eligible: null,
        attempted: rows.length,
        success: successes,
        failed,
        unknownOutcome,
        successRate: rows.length && !unknownOutcome ? successes / rows.length : null,
        adjustedRate:
          rows.length > provider && !unknownOutcome ? successes / (rows.length - provider) : null,
        providerFailures: provider,
        timeoutFailures: reasons.timeout ?? 0,
        requestCount:
          known.length === rows.length && rows.length
            ? known.reduce((n, r) => n + r.requests!, 0)
            : null,
        knownRequests: known.reduce((n, r) => n + r.requests!, 0),
        requestCoverage: `${known.length}/${rows.length}`,
        averageDuration: null,
        reasons,
        lastSuccessAt: times(history.filter((r) => r.status === 'success')),
        lastAttemptAt: times(history),
        sample: rows.length < minimum ? `insufficient (<${minimum})` : 'adequate',
        runtimeAttempts: runtime.length,
        runtimeKnownRequests: runtime.reduce((n, r) => n + (r.requests ?? 0), 0),
        runtimeRequestCoverage: `${runtime.filter((r) => r.requests !== null).length}/${runtime.length}`,
      };
    })
    .sort(
      (a, b) =>
        (a.successRate ?? Infinity) - (b.successRate ?? Infinity) ||
        b.attempted - a.attempted ||
        a.sourceName.localeCompare(b.sourceName),
    );
}

export function parseArgs(args: string[]) {
  const options = {
    days: 30,
    minimum: 10,
    end: new Date().toISOString(),
    output: '',
    runtime: 'runtime/content-completion',
    snapshot: '',
  };
  for (const arg of args) {
    const match = /^--(days|min-samples|as-of|output|runtime|snapshot)=(.+)$/.exec(arg);
    if (!match)
      throw new Error(
        'Use --days=N --min-samples=N --as-of=ISO --output=DIR --runtime=DIR [--snapshot=FILE]',
      );
    const [, key, value] = match;
    if (key === 'days' || key === 'min-samples') {
      const n = Number(value);
      if (!Number.isInteger(n) || n < 1 || n > 3650) throw new Error('Invalid days/sample count.');
      if (key === 'days') options.days = n;
      else options.minimum = n;
    } else if (key === 'as-of') {
      if (!iso(value)) throw new Error('Invalid as-of date.');
      options.end = iso(value)!;
    } else if (key === 'output') options.output = value;
    else if (key === 'runtime') options.runtime = value;
    else options.snapshot = value;
  }
  return options;
}

type Snapshot = {
  capturedAt: string;
  sources: Source[];
  articles: {
    id: string;
    source_id: string;
    completion: Json;
    title?: string;
    url?: string;
    content_text?: string | null;
    full_content_text?: string | null;
  }[];
  runs: Json[];
};
async function readDatabase(start: string, end: string): Promise<Snapshot> {
  loadPipelineEnvironment();
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required.');
  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
    connectionTimeoutMillis: 10000,
  });
  let db: PoolClient | undefined;
  try {
    db = await pool.connect();
    await db.query('begin isolation level repeatable read read only');
    await db.query("set local statement_timeout = '60s'");
    const sources = await db.query<Source>('select id, name, priority from sources order by name');
    // Read JSON timestamps in JS: historical malformed metadata must not abort the scan or be guessed.
    const articles = await db.query<
      Snapshot['articles'][number]
    >(`select id, source_id, title, url, content_text, full_content_text, metadata->'content_completion' as completion
      from raw_articles where metadata ? 'content_completion'`);
    const runs = await db.query(
      `select id, status, started_at::text, finished_at::text, metrics from pipeline_runs
      where step='content_completion' and started_at >= $1::timestamptz and started_at < $2::timestamptz order by started_at`,
      [start, end],
    );
    return {
      capturedAt: new Date().toISOString(),
      sources: sources.rows,
      articles: articles.rows,
      runs: runs.rows,
    };
  } finally {
    try {
      if (db) await db.query('rollback');
    } finally {
      db?.release();
      await pool.end();
    }
  }
}

export async function main(args = process.argv.slice(2)) {
  const options = parseArgs(args);
  const end = options.end,
    start = new Date(Date.parse(end) - options.days * 86400000).toISOString();
  const data: Snapshot = options.snapshot
    ? JSON.parse(await readFile(options.snapshot, 'utf8'))
    : await readDatabase(start, end);
  const inWindow = (at: string) => at >= start && at < end;
  const observations: Observation[] = [];
  const invalid: Record<string, number> = {};
  const bump = (key: string) => {
    invalid[key] = (invalid[key] ?? 0) + 1;
  };
  const articleSources = new Map(data.articles.map((r) => [r.id, r.source_id]));
  for (const row of data.articles) {
    const c = object(row.completion),
      at = iso(c.attempted_at);
    if (!at) {
      bump('metadata_missing_or_invalid_attempted_at');
      continue;
    }
    if (!inWindow(at)) continue;
    if (c.provider && c.provider !== 'firecrawl') {
      bump('non_firecrawl_metadata');
      continue;
    }
    observations.push({
      article: row.id,
      source: row.source_id,
      at,
      status: String(c.status ?? 'unknown'),
      requests: count(c.request_count),
      error: String(c.error ?? ''),
      origin: 'database',
      quality: storedEvidence(row, c),
    });
  }
  let runtimeDirs = 0,
    runtimeInWindow = 0,
    archives = 0;
  const warnings: string[] = [];
  let entries: Dirent[];
  try {
    entries = await readdir(options.runtime, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    warnings.push('Runtime directory absent.');
    entries = [];
  }
  for (const entry of entries) {
    if (entry.name.endsWith('.zip')) archives++;
    if (!entry.isDirectory()) continue;
    runtimeDirs++;
    const dir = join(options.runtime, entry.name);
    let run: Json;
    try {
      run = object(JSON.parse(await readFile(join(dir, 'run.json'), 'utf8')));
    } catch {
      warnings.push(`Unreadable run.json: ${entry.name}`);
      continue;
    }
    const at = iso(run.started_at);
    if (!at) {
      warnings.push(`Missing start timestamp: ${entry.name}`);
      continue;
    }
    if (!inWindow(at)) continue;
    runtimeInWindow++;
    let results: unknown;
    try {
      results = JSON.parse(await readFile(join(dir, 'results.json'), 'utf8'));
    } catch {
      warnings.push(`Missing/unreadable results.json: ${entry.name}`);
      continue;
    }
    if (!Array.isArray(results)) {
      warnings.push(`Invalid results.json: ${entry.name}`);
      continue;
    }
    const seen = new Set<string>();
    for (const raw of results) {
      const r = object(raw),
        id = typeof r.rawArticleId === 'string' ? r.rawArticleId : null;
      if (!id || seen.has(id)) {
        bump('runtime_missing_or_duplicate_article_id');
        continue;
      }
      seen.add(id);
      // Do not guess source_id from a mutable display name. Deleted/metadata-free Raw rows remain unattributed.
      const source = articleSources.get(id);
      if (!source) {
        bump('runtime_article_source_unresolved');
        continue;
      }
      const quality = storedEvidence(
        { title: String(r.title ?? ''), url: String(r.url ?? '') },
        {
          provider: 'firecrawl',
          status: r.status,
          content_type: r.contentType,
          raw_length: r.rawLength,
          content_length: r.contentLength,
          full_content_length: r.fullContentLength,
        },
      );
      if (/^[0-9a-f-]{36}$/i.test(id)) {
        try {
          const markdown = await readFile(join(dir, 'firecrawl-raw-markdown', `${id}.md`), 'utf8');
          const extraction = extractFirecrawlContent(markdown, String(r.sourceName ?? ''));
          quality.fetched = textMetrics(extraction.fullContentText ?? extraction.contentText ?? '');
          if (r.status === 'success' && extraction.contentText?.length === quality.contentUtf16) {
            quality.content = textMetrics(extraction.contentText);
            if (quality.fullUtf16 === 0) quality.full = textMetrics('');
            else if (extraction.fullContentText?.length === quality.fullUtf16)
              quality.full = textMetrics(extraction.fullContentText);
            quality.best = quality.fullUtf16 ? quality.full : quality.content;
            quality.provenance =
              'runtime Markdown replay matches historical extraction lengths; current extractor, not byte-perfect replay';
          }
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
            warnings.push(`Unreadable raw Markdown: ${entry.name}/${id}`);
        }
      }
      observations.push({
        article: id,
        source,
        at: iso(run.finished_at) ?? at,
        status: String(r.status ?? 'unknown'),
        requests: count(r.requestCount),
        error: String(r.error ?? ''),
        origin: 'runtime',
        quality,
      });
    }
  }
  const rows = aggregate(data.sources, observations, options.minimum);
  const quality = qualityReport(
    data.sources,
    observations,
    options.minimum,
    (row) => row.status !== 'success' && failureKind(row.status, row.error).startsWith('provider_'),
  );
  const enriched = rows.map((row) => ({
    ...row,
    ...Object.fromEntries(
      Object.entries(quality.csvRows.find((q) => q.sourceId === row.sourceId) ?? {})
        .filter(([key]) => !['sourceId', 'sourceName'].includes(key))
        .map(([key, value]) => ['quality_' + key, value]),
    ),
  }));
  const observed = rows.filter((r) => r.attempted);
  const total = observed.reduce(
    (t, r) => ({
      attempted: t.attempted + r.attempted,
      success: t.success + r.success,
      failed: t.failed + r.failed,
      provider: t.provider + r.providerFailures,
      unknown: t.unknown + r.unknownOutcome,
      knownRequests: t.knownRequests + r.knownRequests,
    }),
    { attempted: 0, success: 0, failed: 0, provider: 0, unknown: 0, knownRequests: 0 },
  );
  const runMetrics = Object.fromEntries(
    [
      'attempted_count',
      'success_count',
      'failed_count',
      'unusable_count',
      'firecrawl_request_count',
      'retry_count',
      'duration_ms',
    ].map((key) => {
      const values = data.runs.map((run) => count(object(run.metrics)[key]));
      return [
        key,
        {
          knownSum: values.reduce<number>((n, v) => n + (v ?? 0), 0),
          knownRuns: values.filter((v) => v !== null).length,
          totalRuns: data.runs.length,
        },
      ];
    }),
  );
  const pct = (n: number | null) => (n === null ? 'Unknown' : `${(n * 100).toFixed(1)}%`);
  const rate = total.unknown ? null : total.attempted ? total.success / total.attempted : null;
  const adjusted = total.unknown
    ? null
    : total.attempted > total.provider
      ? total.success / (total.attempted - total.provider)
      : null;
  const csvValue = (v: unknown) => `"${String(v ?? 'Unknown').replaceAll('"', '""')}"`;
  const columns = Object.keys(enriched[0] ?? {});
  const csv =
    [
      columns.join(','),
      ...enriched.map((r) =>
        columns
          .map((k) =>
            csvValue(
              typeof r[k as keyof typeof r] === 'object' && r[k as keyof typeof r] !== null
                ? JSON.stringify(r[k as keyof typeof r])
                : r[k as keyof typeof r],
            ),
          )
          .join(','),
      ),
    ].join('\n') + '\n';
  const table = [
    '| Source | Priority* | Attempted articles | Success | Failed/unusable | Raw rate | Adjusted rate | Requests** | Provider failures | Timeout | Sample |',
    '|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---|',
    ...observed.map(
      (r) =>
        `| ${r.sourceName.replaceAll('|', '/')} | ${r.priority} | ${r.attempted} | ${r.success} | ${r.failed} | ${pct(r.successRate)} | ${pct(r.adjustedRate)} | ${r.requestCount ?? `Unknown (known ${r.knownRequests})`} | ${r.providerFailures} | ${r.timeoutFailures} | ${r.sample} |`,
    ),
  ].join('\n');
  const reasons: Record<string, number> = {};
  for (const r of observed)
    for (const [k, v] of Object.entries(r.reasons)) reasons[k] = (reasons[k] ?? 0) + v;
  const names = (rs: typeof rows) =>
    rs
      .map(
        (r) =>
          `${r.sourceName} (${r.success}/${r.attempted}, adjusted ${pct(r.adjustedRate)}, requests ${r.requestCount ?? 'Unknown'})`,
      )
      .join('; ') || 'No qualifying observations';
  const report =
    `# Content Completion Source Reliability\n\nWindow: [${start}, ${end}) — rolling ${options.days} days. Snapshot captured ${data.capturedAt}.\n\n` +
    `## Coverage and denominators\n\nLatest observed attempt per article: ${total.attempted}; success ${total.success}; failed/unusable ${total.failed}; unknown outcome ${total.unknown}. Raw success rate **${pct(rate)}**; excluding ${total.provider} explicit final provider failures: **${pct(adjusted)}**. Known requests for this latest-attempt cohort: ${total.knownRequests}; see per-source request coverage in CSV. These are NOT the complete period's API costs.\n\n` +
    `Database retains ${data.articles.length} latest metadata records (all dates scanned); in-window database observations ${observations.filter((r) => r.origin === 'database' && r.status !== 'skipped').length}. Pipeline runs in window ${data.runs.length}; local runtime directories ${runtimeDirs}, in-window ${runtimeInWindow}; archives not expanded ${archives}. Runtime-only historical attempt/request counts are separately included in CSV. Global pipeline metrics use a separate Run denominator; partial known sums only (not added to the article cohort).\n\n` +
    '| Pipeline metric | Known sum | Runs with value / all runs |\n|---|---:|---:|\n' +
    Object.entries(runMetrics)
      .map(
        ([key, value]) => `| ${key} | ${value.knownSum} | ${value.knownRuns}/${value.totalRuns} |`,
      )
      .join('\n') +
    '\n\n' +
    table +
    `\n\n* Priority/name are CURRENT source configuration, not historical snapshots. **Requests include retries within the selected article attempt, never article count multiplied by retries.\n\n` +
    `## Findings\n\n- Low reliability (adjusted <50%, n>=${options.minimum}): ${names(rows.filter((r) => r.attempted >= options.minimum && r.adjustedRate !== null && r.adjustedRate < 0.5))}\n` +
    `- Sources with non-provider final failures (requires inspection, not proof of intrinsic source unreliability): ${names(rows.filter((r) => r.failed > r.providerFailures))}\n` +
    `- High reliability (adjusted >=80%, n>=${options.minimum}): ${names(rows.filter((r) => r.attempted >= options.minimum && r.adjustedRate !== null && r.adjustedRate >= 0.8))}\n` +
    `- Request-heavy / low output (known requests >=20, success/request <0.25): ${names(rows.filter((r) => r.requestCount !== null && r.requestCount >= 20 && r.success / r.requestCount < 0.25))}\n` +
    `- Final failure reasons: ${JSON.stringify(reasons)}\n\n` +
    `## Statistical limits\n\n- Eligible Count and Average Duration are Unknown: no per-source historical eligibility snapshots or per-article durations. Run wall time must not be divided among concurrent sources.\n` +
    `- Historical success uses persisted completion status=success (existing extraction + successful Raw write), not HTTP success. Unusable counts as failed body acquisition. Does not claim full_content_text is present or audit editorial quality.\n` +
    `- DB completion JSON overwrites prior attempts; deleted Raw rows are absent. Last success/attempt are last OBSERVED in-window times; Unknown does not imply never succeeded. Unattempted and skipped articles are not failures. Latest failures can mask earlier successes.\n` +
    `- Runtime rows use Run finish/start time (no per-article timestamp), attribute source only via Raw ID, and use only one record per run/article. Main cohort selects latest per article across DB/runtime, never sums duplicate views. Full runtime history and latest-only cohort have different denominators. Boundary-time precision and absent artifacts limit coverage.\n` +
    `- Errors are unstructured: classify only identifiable final errors. 429/quota/auth/service errors are excluded from adjusted rate; timeouts and unknown failures remain visible and must not be interpreted as source proof. Retry intermediate errors/HTTP codes are not retained in metadata; recovered provider failures cannot be reconstructed.\n` +
    `- n<${options.minimum} flags insufficient sample; selected articles are not random (short text, pending stage1, source rank/limits), so rates describe observed selections, not intrinsic source reliability.\n\n` +
    `## Recommendations (no production change)\n\nUse adjusted rate only after adequate sample and inspect unknown/timeout failures before lowering source selection. Treat request yield as a cost signal, preserve exploration for small samples, and retain source fairness; priority alone is not a completion success predictor. For aggregators such as Hacker News, inspect target hostname before penalizing the feed. Provider quota/rate/service failures should influence key/provider availability, not Source Priority.\n\n` +
    `Minimum future collection proposal: append one immutable per-article attempt record with run_id, raw_id, source_id, source-priority snapshot, extraction outcome, start/end/duration, actual request_count; include structured HTTP/provider error and per-request retry events. Save per-source preselection eligible/selected counts per Run. Reuse results.json (incremental durable flush) or an external diagnostic ledger; do not alter production in this task.\n\n` +
    `## Missing/invalid evidence\n\n${JSON.stringify(invalid)}\n\n${warnings.join('\n') || 'No artifact parse warnings.'}\n` +
    quality.markdown;
  const output = resolve(
    options.output || `runtime/reports/content-completion-reliability/${end.replaceAll(':', '-')}`,
  );
  await mkdir(output, { recursive: true });
  await writeFile(join(output, 'report.md'), report);
  await writeFile(join(output, 'sources.csv'), csv);
  // Summary includes only requested short samples (<=500 chars); no keys, full body or raw errors.
  await writeFile(
    join(output, 'summary.json'),
    JSON.stringify(
      {
        start,
        end,
        capturedAt: data.capturedAt,
        total,
        runMetrics,
        rate,
        adjusted,
        rows,
        quality: { global: quality.global, bySource: quality.bySource, samples: quality.samples },
        coverage: {
          runtimeDirs,
          runtimeInWindow,
          archives,
          invalid,
          warnings,
          pipelineRuns: data.runs.length,
        },
      },
      null,
      2,
    ),
  );
  console.log(
    `Window ${start} — ${end}\nObserved unique articles ${total.attempted}; raw ${pct(rate)}; adjusted ${pct(adjusted)}\n` +
      table +
      `\nBody quality coverage: ${quality.global.best.known}/${quality.global.attempted}; confirmed ≥100/200/400/800 Words: ${[100, 200, 400, 800].map((n) => pct(quality.global.thresholds['words_' + n].confirmedRate)).join(' / ')}\nReports: ${output}`,
  );
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  main().catch((error) => {
    console.error(
      'Reliability analysis failed:',
      error instanceof Error ? error.message : 'Unknown error',
    );
    process.exitCode = 1;
  });
