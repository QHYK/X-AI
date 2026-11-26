/** Analysis-only text metrics; does not change Completion extraction or acceptance. */
import type { Observation } from './analyze-content-completion.js';
export const COMPLETION_IMPLEMENTATION_NOTES = `### Actual implementation checked

- Transport success: response.ok, body.success !== false, and a non-whitespace Markdown string at body.markdown or body.data.markdown (content-completion.ts:536,893). HTTP success without Markdown is unusable, not Completion success.
- Effective content: useful() requires clean(value).length >= 80 UTF-16 code units (lines 174,778). Markdown syntax and URLs still count in this production length test; it is not a Word count or semantic quality check.
- Priority: Abstract, AI Takeaways/Takeaways, Key Points, Executive Summary, Summary/Overview, Description/Programme Description; each uses the same 80-unit minimum. These selected sections write content_text and NULL full_content_text (lines 612–637).
- Institutional release sources use a lead summary, stop before tables/technical notes and cap it at 2,500 units; full_content_text stays NULL. Ordinary Article Body is capped at 4,000 units for content_text; full_content_text is written only when the cleaned body exceeds 4,000 units (lines 639–726).
- Completion success requires extraction plus exactly one successful Raw update. Failure/unusable passes NULL content into coalesce, so the old RSS text can remain; full_content_text is cleared by that write (lines 409–499,806–824).
- Metadata stores raw_length, content_length and full_content_length as UTF-16 lengths, not Words; runtime results repeat these and raw Markdown is separately stored. Short success and success without full_content_text are both expected by design (lines 828–877; scripts/complete-content.ts).

`;
export type TextMetric = { words: number; characters: number; han: number; text: string };
export type QualityEvidence = {
  title: string;
  url: string;
  contentType: string | null;
  rawUtf16: number | null;
  contentUtf16: number | null;
  fullUtf16: number | null;
  fetched: TextMetric | null;
  content: TextMetric | null;
  full: TextMetric | null;
  best: TextMetric | null;
  fullNonempty: boolean | null;
  provenance: string;
  storedPreview: string | null;
};
export function textMetrics(value: string): TextMetric {
  // Persisted text already passed Completion cleaning. Only remove display syntax here, not sections.
  const text = value
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\[[^\]]*\]/g, '$1')
    .replace(/^\s*\[[^\]]+\]:\s*\S+.*$/gm, ' ')
    .replace(/https?:\/\/[^\s<>]+/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;|&#160;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(
      /^\s*(?:skip to (?:main content|content|navigation)|site search|home|menu|search)\s*$/gim,
      ' ',
    )
    .replace(/^\s*(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+\.\s+)/gm, '')
    .replace(/[*_`~|]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return {
    words: (text.match(/[\p{Script=Latin}\p{N}]+(?:['’-][\p{Script=Latin}\p{N}]+)*/gu) ?? [])
      .length,
    characters: Array.from(text.replace(/\s/g, '')).length,
    han: (text.match(/\p{Script=Han}/gu) ?? []).length,
    text,
  };
}
const numeric = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null);
export function storedEvidence(
  row: {
    title?: string;
    url?: string;
    content_text?: string | null;
    full_content_text?: string | null;
  },
  c: Record<string, unknown>,
): QualityEvidence {
  const contentUtf16 = numeric(c.content_length),
    fullUtf16 = numeric(c.full_content_length);
  const trusted = c.provider === 'firecrawl' && c.status === 'success';
  const content =
    trusted &&
    contentUtf16 !== null &&
    contentUtf16 > 0 &&
    typeof row.content_text === 'string' &&
    row.content_text.length === contentUtf16
      ? textMetrics(row.content_text)
      : null;
  const full =
    trusted &&
    fullUtf16 !== null &&
    fullUtf16 > 0 &&
    typeof row.full_content_text === 'string' &&
    row.full_content_text.length === fullUtf16
      ? textMetrics(row.full_content_text)
      : fullUtf16 === 0
        ? textMetrics('')
        : null;
  // Failed attempts do not overwrite RSS text. Zero here means no valid body delivered, not empty RSS.
  const best =
    c.provider === 'firecrawl' && ['failed', 'unusable'].includes(String(c.status))
      ? textMetrics('')
      : fullUtf16 !== null && fullUtf16 > 0
        ? full
        : content;
  return {
    title: row.title ?? '',
    url: row.url ?? '',
    contentType: typeof c.content_type === 'string' ? c.content_type : null,
    rawUtf16: numeric(c.raw_length),
    contentUtf16,
    fullUtf16,
    fetched: null,
    content,
    full,
    best,
    fullNonempty: fullUtf16 === null ? null : fullUtf16 > 0,
    storedPreview:
      fullUtf16 && full
        ? Array.from(row.full_content_text ?? '')
            .slice(0, 500)
            .join('')
        : content
          ? Array.from(row.content_text ?? '')
              .slice(0, 500)
              .join('')
          : null,
    provenance:
      trusted && content
        ? 'successful-write metadata + exact stored UTF16 length (no historical hash)'
        : best && c.status !== 'success'
          ? 'failed/unusable attempt; no valid body delivered'
          : 'Unknown: missing or mismatching stored-text evidence',
  };
}
const thresholds = [
  ['words', 100],
  ['words', 200],
  ['words', 400],
  ['words', 800],
  ['characters', 200],
  ['characters', 400],
] as const;
const buckets = ['0', '1–99', '100–199', '200–399', '400–799', '800–1499', '1500+', 'Unknown'];
export function percentile(values: number[], p: number): number | null {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b),
    i = (s.length - 1) * p,
    lo = Math.floor(i),
    hi = Math.ceil(i);
  return s[lo] + (s[hi] - s[lo]) * (i - lo);
}
export function metricSummary(values: (TextMetric | null)[]) {
  const known = values.filter((v): v is TextMetric => v !== null);
  const mean = (key: 'words' | 'characters' | 'han') =>
    known.length ? known.reduce((n, v) => n + v[key], 0) / known.length : null;
  const distribution = Object.fromEntries(buckets.map((k) => [k, 0]));
  for (const v of values) {
    const key = !v
      ? 'Unknown'
      : v.words === 0
        ? '0'
        : v.words < 100
          ? '1–99'
          : v.words < 200
            ? '100–199'
            : v.words < 400
              ? '200–399'
              : v.words < 800
                ? '400–799'
                : v.words < 1500
                  ? '800–1499'
                  : '1500+';
    distribution[key]++;
  }
  return {
    known: known.length,
    unknown: values.length - known.length,
    coverage: values.length ? known.length / values.length : null,
    averageWords: mean('words'),
    medianWords: percentile(
      known.map((v) => v.words),
      0.5,
    ),
    p25Words: percentile(
      known.map((v) => v.words),
      0.25,
    ),
    p75Words: percentile(
      known.map((v) => v.words),
      0.75,
    ),
    averageCharacters: mean('characters'),
    medianCharacters: percentile(
      known.map((v) => v.characters),
      0.5,
    ),
    averageHan: mean('han'),
    medianHan: percentile(
      known.map((v) => v.han),
      0.5,
    ),
    distribution,
  };
}
export function qualitySummary(rows: Observation[], isProvider: (r: Observation) => boolean) {
  const metrics = (field: 'best' | 'fetched' | 'content' | 'full') =>
    metricSummary(rows.map((r) => r.quality?.[field] ?? null));
  const adjusted = rows.filter((r) => !isProvider(r));
  const rates = (rs: Observation[]) =>
    Object.fromEntries(
      thresholds.map(([key, n]) => {
        const known = rs.filter((r) => r.quality?.best != null),
          pass = known.filter((r) => r.quality!.best![key] >= n).length;
        return [
          `${key}_${n}`,
          {
            confirmed: pass,
            attempted: rs.length,
            known: known.length,
            unknown: rs.length - known.length,
            confirmedRate: rs.length ? pass / rs.length : null,
            knownRate: known.length ? pass / known.length : null,
            coverage: rs.length ? known.length / rs.length : null,
          },
        ];
      }),
    );
  const fullKnown = rows.filter((r) => r.quality?.fullNonempty != null),
    fullCount = fullKnown.filter((r) => r.quality?.fullNonempty).length;
  const nums = (key: 'rawUtf16' | 'contentUtf16' | 'fullUtf16') => {
    const ns = rows.map((r) => r.quality?.[key]).filter((v): v is number => typeof v === 'number');
    return {
      known: ns.length,
      unknown: rows.length - ns.length,
      average: ns.length ? ns.reduce((n, v) => n + v, 0) / ns.length : null,
      median: percentile(ns, 0.5),
    };
  };
  return {
    attempted: rows.length,
    knownRequests: rows.reduce((n, r) => n + (r.requests ?? 0), 0),
    requestCoverage: rows.filter((r) => r.requests !== null).length,
    contentTypes: rows.reduce<Record<string, number>>((counts, r) => {
      const type = r.quality?.contentType ?? 'Unknown';
      counts[type] = (counts[type] ?? 0) + 1;
      return counts;
    }, {}),
    completionSuccess: rows.filter((r) => r.status === 'success').length,
    completionSuccessRate: rows.length
      ? rows.filter((r) => r.status === 'success').length / rows.length
      : null,
    providerFailures: rows.length - adjusted.length,
    fullNonempty: fullCount,
    fullNonemptyKnown: fullKnown.length,
    fullNonemptyConfirmedRate: rows.length ? fullCount / rows.length : null,
    fullNonemptyKnownRate: fullKnown.length ? fullCount / fullKnown.length : null,
    best: metrics('best'),
    fetched: metrics('fetched'),
    content: metrics('content'),
    full: metrics('full'),
    rawRecordedUtf16: nums('rawUtf16'),
    contentRecordedUtf16: nums('contentUtf16'),
    fullRecordedUtf16: nums('fullUtf16'),
    thresholds: rates(rows),
    adjustedThresholds: rates(adjusted),
  };
}
export function qualityReport(
  sources: { id: string; name: string }[],
  rows: Observation[],
  minimum: number,
  isProvider: (r: Observation) => boolean,
) {
  const latest = new Map<string, Observation>();
  for (const row of rows) {
    if (row.status === 'skipped') continue;
    const old = latest.get(row.article);
    if (!old || row.at > old.at || (row.at === old.at && row.origin === 'database'))
      latest.set(row.article, row);
  }
  const all = [...latest.values()],
    global = qualitySummary(all, isProvider);
  const bySource = sources.map((s) => ({
    ...s,
    ...qualitySummary(
      all.filter((r) => r.source === s.id),
      isProvider,
    ),
  }));
  const pct = (v: number | null) => (v === null ? 'Unknown' : (v * 100).toFixed(2) + '%');
  const number = (v: number | null) => (v === null ? 'Unknown' : v.toFixed(1));
  const rank = (n: 200 | 400) => {
    const key = `words_${n}`;
    const sorted = bySource
      .filter((s) => s.attempted)
      .sort(
        (a, b) =>
          (a.thresholds[key].confirmedRate ?? Infinity) -
            (b.thresholds[key].confirmedRate ?? Infinity) || b.attempted - a.attempted,
      );
    return (
      `### ≥${n} Words ranking (confirmed / all attempted)\n\n|Source|N|Completion success|Full non-empty|Coverage|Confirmed rate|Known-only rate|Provider-excluded confirmed|Provider-excluded known|Sample|\n|---|---:|---:|---:|---:|---:|---:|---:|---:|---|\n` +
      sorted
        .map(
          (s) =>
            `|${s.name.replaceAll('|', '/')}|${s.attempted}|${pct(s.completionSuccessRate)}|${s.fullNonempty}/${s.fullNonemptyKnown} known|${pct(s.best.coverage)}|${pct(s.thresholds[key].confirmedRate)}|${pct(s.thresholds[key].knownRate)}|${pct(s.adjustedThresholds[key].confirmedRate)}|${pct(s.adjustedThresholds[key].knownRate)}|${s.attempted < minimum ? 'insufficient' : 'adequate'}|`,
        )
        .join('\n')
    );
  };
  const samples: unknown[] = [];
  for (const source of bySource.filter(
    (s) =>
      s.attempted >= minimum &&
      s.thresholds.words_200.confirmedRate !== null &&
      s.thresholds.words_200.confirmedRate < 0.8,
  )) {
    const short = all
      .filter(
        (r) =>
          r.source === source.id &&
          r.status === 'success' &&
          r.quality?.best &&
          r.quality.best.words < 200,
      )
      .sort((a, b) => a.quality!.best!.words - b.quality!.best!.words)
      .slice(0, 5);
    for (const r of short)
      samples.push({
        source: source.name,
        articleId: r.article,
        title: r.quality!.title,
        url: r.quality!.url,
        status: r.status,
        contentType: r.quality!.contentType,
        words: r.quality!.best!.words,
        characters: r.quality!.best!.characters,
        han: r.quality!.best!.han,
        fullNonempty: r.quality!.fullNonempty,
        provenance: r.quality!.provenance,
        storedPreview: r.quality!.storedPreview ?? '',
      });
  }
  const frequentShort = bySource.filter(
    (s) =>
      s.attempted >= minimum &&
      s.knownRequests >= 20 &&
      s.best.medianWords !== null &&
      s.best.medianWords < 200,
  );
  const costTable =
    '### Request-heavy, typically short retained text (n≥minimum, ≥20 known requests, median <200 Words)\n\n|Source|Attempts|Known requests|Request coverage|Median Words|Mean Han|≥200 Words confirmed|\n|---|---:|---:|---:|---:|---:|---:|\n' +
    frequentShort
      .sort((a, b) => b.knownRequests - a.knownRequests)
      .map(
        (s) =>
          `|${s.name}|${s.attempted}|${s.knownRequests}|${s.requestCoverage}/${s.attempted}|${number(s.best.medianWords)}|${number(s.best.averageHan)}|${pct(s.thresholds.words_200.confirmedRate)}|`,
      )
      .join('\n');
  const typeTable =
    '### Content types (same cohort)\n\n|Type|N|Median Words|Confirmed ≥200 Words|Confirmed ≥400 Words|\n|---|---:|---:|---:|---:|\n' +
    Object.keys(global.contentTypes)
      .map((type) => {
        const group = qualitySummary(
          all.filter((r) => (r.quality?.contentType ?? 'Unknown') === type),
          isProvider,
        );
        return `|${type}|${group.attempted}|${number(group.best.medianWords)}|${pct(group.thresholds.words_200.confirmedRate)}|${pct(group.thresholds.words_400.confirmedRate)}|`;
      })
      .join('\n');
  const md =
    `\n## Body quality supplement\n\n${COMPLETION_IMPLEMENTATION_NOTES}Main thresholds use the longest retained Completion result: full_content_text when historical metadata says full>0, otherwise content_text; missing expected full text is Unknown, not a shortened-text substitute. Failed/unusable attempts have confirmed zero delivered valid body, but retained RSS content_text is Unknown for Firecrawl attribution.\n\n` +
    `Words = Latin-script/alphanumeric tokens (apostrophes/hyphens inside a token); Han is counted separately, never turned into English words. Characters = Unicode code points excluding whitespace, after analytical Markdown/URL/HTML syntax stripping. Historical numeric lengths are UTF16 units BEFORE this analytical stripping, not Words or cleaned Characters. Already-persisted text passed production cleaning; runtime Markdown is re-extracted using existing extractFirecrawlContent. Semantic navigation/paywall detection is not guaranteed.\n\n` +
    `Successful write metadata + exact UTF16 length match supports attribution of stored text to Completion. No text hash exists, so equal-length later edits cannot be ruled out; mismatches and missing metadata/text remain Unknown. Old successful records with missing length fields are not replaced with current RSS text.\n\n` +
    `|Metric|Value|\n|---|---|\n|Attempted|${global.attempted}|\n|Completion Success|${global.completionSuccess} (${pct(global.completionSuccessRate)})|\n|Full non-empty|${global.fullNonempty}; confirmed/all ${pct(global.fullNonemptyConfirmedRate)}; known-only ${pct(global.fullNonemptyKnownRate)}; known ${global.fullNonemptyKnown}|\n|Best-text coverage|${pct(global.best.coverage)}; Unknown ${global.best.unknown}|\n|Mean / median Words|${number(global.best.averageWords)} / ${number(global.best.medianWords)}|\n|P25 / P75 Words|${number(global.best.p25Words)} / ${number(global.best.p75Words)}|\n|Mean / median Characters|${number(global.best.averageCharacters)} / ${number(global.best.medianCharacters)}|\n|Mean / median Han|${number(global.best.averageHan)} / ${number(global.best.medianHan)}|\n\n` +
    '|Threshold|Confirmed/all attempts|Known-only|Coverage|Provider-excluded confirmed/all|Provider-excluded known-only|\n|---|---:|---:|---:|---:|---:|\n' +
    Object.entries(global.thresholds)
      .map(
        ([k, t]) =>
          `|${k}|${pct(t.confirmedRate)} (${t.confirmed}/${t.attempted})|${pct(t.knownRate)}|${pct(t.coverage)}|${pct(global.adjustedThresholds[k].confirmedRate)}|${pct(global.adjustedThresholds[k].knownRate)}|`,
      )
      .join('\n') +
    '\n\n### Separate text views (known samples only)\n\n|View|Known|Unknown|Mean Words|Median Words|P25 / P75|Mean Characters|Median Characters|\n|---|---:|---:|---:|---:|---:|---:|---:|\n' +
    (['fetched', 'content', 'full', 'best'] as const)
      .map((k) => {
        const s = global[k];
        return `|${k}|${s.known}|${s.unknown}|${number(s.averageWords)}|${number(s.medianWords)}|${number(s.p25Words)} / ${number(s.p75Words)}|${number(s.averageCharacters)}|${number(s.medianCharacters)}|`;
      })
      .join('\n') +
    `\n\nHistorical numeric length distributions: ${JSON.stringify({ raw: global.rawRecordedUtf16, content: global.contentRecordedUtf16, full: global.fullRecordedUtf16 })}. Original raw Markdown missing means fetched Words Unknown, even if raw_length exists.\n\nWord bins (best retained result): ${JSON.stringify(global.best.distribution)}\n\n` +
    typeTable +
    '\n\n' +
    rank(200) +
    '\n\n' +
    rank(400) +
    '\n\n' +
    costTable +
    '\n\n### Manual short-body samples (up to 5 per adequately sampled source with <80% confirmed ≥200 Words)\n\n' +
    samples
      .map((s) => {
        const v = s as Record<string, unknown>;
        return `- ${JSON.stringify({ ...v, storedPreview: undefined })}\n\n> ${String(v.storedPreview).replaceAll('\n', ' ')}\n`;
      })
      .join('\n') +
    '\n\nInterpretation: Completion success measures minimum Stage1 usability, not full-article quality. A 200-Word signal can flag brief previews; 400 Words can also penalize intentional abstracts, native summaries, short reporting and Chinese text. Compare by content_type/language and use as a soft candidate-ranking signal only after manual review. Provider failures remain separate. Short body length alone cannot classify paywalls, normal abstracts or completeness. Login/navigation text can still be long enough to pass any length threshold; Chinese sources must be assessed with Han/Character metrics instead of English Words. Original stored previews below are deliberately not cleaned so a reviewer can see noise. No production thresholds changed.\n';
  const csvRows = bySource.map((s) => ({
    sourceId: s.id,
    sourceName: s.name,
    attempted: s.attempted,
    completionSuccess: s.completionSuccess,
    completionSuccessRate: s.completionSuccessRate,
    knownRequests: s.knownRequests,
    requestCoverage: s.requestCoverage,
    contentTypes: s.contentTypes,
    fullNonempty: s.fullNonempty,
    fullNonemptyKnown: s.fullNonemptyKnown,
    fullNonemptyConfirmedRate: s.fullNonemptyConfirmedRate,
    fullNonemptyKnownRate: s.fullNonemptyKnownRate,
    ...s.best,
    ...Object.fromEntries(
      Object.entries(s.best.distribution).map(([key, value]) => ['wordBin_' + key, value]),
    ),
    ...Object.fromEntries(
      Object.entries(s.thresholds).flatMap(([key, t]) => [
        [key + '_confirmed', t.confirmed],
        [key + '_confirmedRate', t.confirmedRate],
        [key + '_knownRate', t.knownRate],
        [key + '_coverage', t.coverage],
        [key + '_providerExcludedConfirmedRate', s.adjustedThresholds[key].confirmedRate],
        [key + '_providerExcludedKnownRate', s.adjustedThresholds[key].knownRate],
        [key + '_providerExcludedCoverage', s.adjustedThresholds[key].coverage],
      ]),
    ),
    thresholds: s.thresholds,
    providerFailures: s.providerFailures,
    adjustedThresholds: s.adjustedThresholds,
    fetched: s.fetched,
    content: s.content,
    full: s.full,
    rawRecordedUtf16: s.rawRecordedUtf16,
    contentRecordedUtf16: s.contentRecordedUtf16,
    fullRecordedUtf16: s.fullRecordedUtf16,
  }));
  return { global, bySource, samples, markdown: md, csvRows };
}
