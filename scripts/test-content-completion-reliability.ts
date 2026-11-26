import assert from 'node:assert/strict';
import {
  aggregate,
  failureKind,
  parseArgs,
  type Observation,
} from './analyze-content-completion.js';
const source = { id: 's', name: 'Example', priority: 'High' };
const row = (
  article: string,
  status: string,
  error = '',
  requests: number | null = 1,
  at = '2026-11-20T01:00:00Z',
): Observation => ({ article, source: 's', status, error, requests, at, origin: 'database' });
const data = [
  row('a', 'success', '', 3),
  row('b', 'unusable'),
  row('c', 'failed', 'Firecrawl HTTP 429', 2),
  row('d', 'failed', 'Insufficient credits'),
  row('e', 'failed', 'Firecrawl HTTP 503'),
  row('f', 'failed', 'TimeoutError'),
  row('g', 'failed', 'Unknown transport failure', null),
  row('h', 'skipped', 'special_source_skip', 0),
];
const result = aggregate(
  [source, { id: 'untouched', name: 'Untouched', priority: 'low' }],
  data,
  10,
);
const a = result.find((r) => r.sourceId === 's')!;
assert.equal(a.attempted, 7);
assert.equal(a.success, 1);
assert.equal(a.failed, 6);
assert.equal(a.providerFailures, 3);
assert.equal(a.timeoutFailures, 1);
assert.equal(a.successRate, 1 / 7);
assert.equal(a.adjustedRate, 1 / 4);
assert.equal(a.knownRequests, 9);
assert.equal(a.requestCount, null);
assert.equal(a.requestCoverage, '6/7');
assert.equal(a.averageDuration, null);
assert.equal(a.eligible, null);
assert.match(a.sample, /insufficient/);
const untouched = result.find((r) => r.sourceId === 'untouched')!;
assert.equal(untouched.failed, 0);
assert.equal(untouched.successRate, null);
const duplicate = aggregate(
  [source],
  [
    row('a', 'failed', 'Firecrawl HTTP 429', 2),
    { ...row('a', 'success', '', 3, '2026-11-21T00:00:00Z'), origin: 'runtime' },
    row('a', 'success', '', 3, '2026-11-21T00:00:01Z'),
  ],
)[0];
assert.equal(duplicate.attempted, 1);
assert.equal(duplicate.success, 1);
assert.equal(duplicate.requestCount, 3);
assert.equal(duplicate.runtimeAttempts, 1);
assert.equal(duplicate.lastSuccessAt, '2026-11-21T00:00:01Z');
assert.equal(aggregate([source], [row('a', 'unknown')])[0].successRate, null);
assert.equal(aggregate([source], [row('a', 'failed', 'quota exhausted')])[0].adjustedRate, null);
assert.equal(
  failureKind('failed', 'completion_processing_failed_08006'),
  'processing_or_persistence',
);
assert.equal(failureKind('failed', 'We do not support this site'), 'source_access_or_unsupported');
assert.equal(failureKind('unusable', ''), 'content_unusable');
assert.equal(failureKind('success', '429 retry recovered'), 'success');
assert.equal(parseArgs([]).days, 30);
assert.equal(parseArgs(['--days=7']).days, 7);
for (const arg of ['--days=0', '--days=NaN', '--days=-1', '--as-of=bad', '--unknown=x'])
  assert.throws(() => parseArgs([arg]));
console.log(
  'PASS effective-body outcomes, provider/timeout separation, unique articles vs retry requests, latest observation dedupe, partial/unknown evidence and CLI validation.',
);

// Body quality must never reuse RSS after a failed Completion or infer Words from numeric raw_length.
const { textMetrics, storedEvidence, qualitySummary, percentile, qualityReport } =
  await import('./content-completion-quality.js');
const { extractFirecrawlContent } = await import('../src/processing/content-completion.js');
const body = '# Heading\n[Read the article](https://example.test/long-url) **plain** text 中文汉字';
const metric = textMetrics(body);
assert.equal(metric.words, 6); // Heading Read the article plain text = 6 Latin tokens
assert.equal(metric.han, 4);
assert.ok(!metric.text.includes('https://'));
assert.equal(textMetrics('𠀀 中 hello').han, 2);
assert.equal(textMetrics('𠀀 中 hello').characters, 7);
assert.equal(percentile([1, 2, 3, 4], 0.25), 1.75);
const success = {
  provider: 'firecrawl',
  status: 'success',
  content_type: 'summary',
  content_length: body.length,
  full_content_length: 0,
  raw_length: 9000,
};
const evidence = storedEvidence(
  { title: 'Title', url: 'https://example.test', content_text: body },
  success,
);
assert.equal(evidence.content?.words, metric.words);
assert.equal(evidence.fullNonempty, false);
assert.equal(evidence.fetched, null);
assert.equal(evidence.rawUtf16, 9000);
assert.equal(storedEvidence({ content_text: 'RSS teaser' }, success).best, null);
const failed = storedEvidence(
  { content_text: 'RSS '.repeat(1000) },
  { ...success, status: 'failed', content_length: 0 },
);
assert.equal(failed.content, null);
assert.equal(failed.best?.words, 0);
const longBody = 'word '.repeat(900);
const full = storedEvidence(
  { content_text: body, full_content_text: longBody },
  { ...success, full_content_length: longBody.length },
);
assert.equal(full.best?.words, 900);
assert.equal(
  storedEvidence({ content_text: body }, { ...success, full_content_length: 9000 }).best,
  null,
);
const qualityRows = [
  { ...row('body', 'success'), quality: full },
  { ...row('missing', 'success'), quality: storedEvidence({}, success) },
  { ...row('provider', 'failed', 'quota exhausted'), quality: failed },
];
const q = qualitySummary(qualityRows, (r) =>
  failureKind(r.status, r.error).startsWith('provider_'),
);
assert.equal(q.best.unknown, 1);
assert.equal(q.thresholds.words_200.confirmedRate, 1 / 3);
assert.equal(q.thresholds.words_200.knownRate, 1 / 2);
assert.equal(q.adjustedThresholds.words_200.confirmedRate, 1 / 2);
assert.equal(q.adjustedThresholds.words_200.knownRate, 1);
assert.equal(q.content.unknown, 2);
assert.equal(q.fetched.unknown, 3);
assert.equal(q.best.distribution.Unknown, 1);
assert.equal(q.best.distribution['0'], 1);
const report = qualityReport(
  [source],
  [...qualityRows, { ...qualityRows[0], at: '2026-11-20T02:00:00Z' }],
  1,
  () => false,
);
assert.equal(report.global.attempted, 3);
assert.ok(report.markdown.includes('≥200 Words ranking'));
assert.ok(report.markdown.includes('≥400 Words ranking'));
assert.equal(extractFirecrawlContent('x'.repeat(79), null).contentText, null);
assert.equal(extractFirecrawlContent('x'.repeat(80), null).contentText?.length, 80);
assert.equal(extractFirecrawlContent('x'.repeat(4000), null).fullContentText, null);
assert.equal(extractFirecrawlContent('x'.repeat(4001), null).fullContentText?.length, 4001);
assert.equal(
  extractFirecrawlContent('# Abstract\n' + 'x'.repeat(100), null).contentType,
  'abstract',
);
assert.equal(extractFirecrawlContent('# Abstract\n' + 'x'.repeat(100), null).fullContentText, null);
console.log(
  'PASS body provenance, RSS isolation, CJK/Words/Unicode counting, quantiles, Unknown denominators, provider adjustment, dedup and unchanged production extraction thresholds.',
);
