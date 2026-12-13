import assert from 'node:assert/strict';
import type { Pool } from 'pg';
import { fetchXkcdComic, xkcdComicNumber } from '../src/processing/xkcd-source.js';
import { completeXkcdSource, existingHtmlTitleText } from '../src/processing/xkcd-completion.js';
import { extractExplanation, fetchExplainXkcd } from '../src/processing/explain-xkcd.js';
import { enrichDailyXkcd, parseXkcdExplanation } from '../src/processing/xkcd-postprocess.js';
import { getDailyBriefForDailyDate } from '../src/lib/daily-brief.js';

assert.equal(xkcdComicNumber('https://xkcd.com/2992/'), 2992);
assert.equal(xkcdComicNumber('https://example.com/2992/'), null);
const official = await fetchXkcdComic(
  2992,
  async () =>
    Response.json({
      num: 2992,
      title: 'UK Coal',
      img: 'https://imgs.xkcd.com/comics/uk_coal.png',
      alt: 'The rabbits have mined coal.',
      transcript: '',
      year: '2024',
      month: '9',
      day: '30',
    }) as never,
);
assert.equal(official.title, 'UK Coal');
assert.equal(official.metadata.title_text, 'The rabbits have mined coal.');
assert.equal(official.metadata.transcript, null);
assert.equal(official.metadata.published_date, '2024-09-30');
assert.equal(existingHtmlTitleText('<img title="Fallback joke" src="a">'), 'Fallback joke');

const completionWrites: string[] = [];
const completionDb = {
  async query(sql: string) {
    if (sql.startsWith('select'))
      return {
        rows: [
          {
            id: 'raw-1',
            url: 'https://xkcd.com/2992/',
            content_text: null,
            metadata: { other: 1 },
          },
        ],
      };
    completionWrites.push(sql);
    return { rowCount: 1 };
  },
} as unknown as Pool;
const completed = await completeXkcdSource(
  completionDb,
  {
    startAt: '2024-09-30T00:00:00Z',
    endAt: '2024-10-01T00:00:00Z',
  },
  async () =>
    Response.json({
      num: 2992,
      title: 'UK Coal',
      img: official.imageUrl,
      alt: 'Joke',
      transcript: null,
      year: '2024',
      month: '9',
      day: '30',
    }) as never,
);
assert.equal(completed.updated, 1);
assert.match(completionWrites[0]!, /metadata=jsonb_set/);

const fallbackDb = {
  async query(sql: string) {
    if (sql.startsWith('select'))
      return {
        rows: [
          {
            id: 'raw-2',
            url: 'https://xkcd.com/2992/',
            content_text: '<img title="Old joke">',
            metadata: {},
          },
        ],
      };
    return { rowCount: 1 };
  },
} as unknown as Pool;
const fallback = await completeXkcdSource(
  fallbackDb,
  { startAt: 'a', endAt: 'b' },
  async () => new Response('', { status: 503 }) as never,
);
assert.equal(fallback.failed, 1);

const wikiHtml = `<div class="mw-parser-output"><h2><span id="Explanation">Explanation</span></h2>
<p class="ambox">Incomplete</p><p>The long explanation of a joke and its scientific context has enough substance to remain useful even when marked incomplete.</p>
<h2><span id="Transcript">Transcript</span></h2><p>Not explanation.</p><h1><span id="Discussion">Discussion</span></h1><p>User comment.</p></div>`;
assert.ok(extractExplanation(wikiHtml)?.includes('scientific context'));
assert.ok(!extractExplanation(wikiHtml)?.includes('User comment'));
assert.equal(extractExplanation('<h2 id="Explanation">Explanation</h2><p>Empty</p>'), null);
assert.equal(
  await fetchExplainXkcd(2992, async () => new Response('', { status: 404 }) as never),
  null,
);
assert.throws(() => parseXkcdExplanation('{"summary":"only one"}'));

const items: Array<{
  id: string;
  raw_id: string;
  title: string;
  url: string;
  image_url: string;
  metadata: Record<string, unknown>;
  summary: string;
  summary_zh: string;
}> = [
  {
    id: 'pc-1',
    raw_id: 'raw-1',
    title: 'UK Coal',
    url: 'https://xkcd.com/2992/',
    image_url: official.imageUrl,
    metadata: { xkcd: official.metadata },
    summary: 'old',
    summary_zh: '旧',
  },
];
const writes: string[] = [];
const updatedContentIds: string[] = [];
const db = {
  async query(sql: string) {
    if (sql.startsWith('select')) return { rows: items };
    writes.push(sql);
    return { rowCount: 1 };
  },
  async connect() {
    return {
      query: async (sql: string, values?: unknown[]) => {
        writes.push(sql);
        if (sql.includes('update processed_contents')) updatedContentIds.push(String(values?.[0]));
        return { rowCount: 1 };
      },
      release() {},
    };
  },
} as unknown as Pool;
let modelInput: unknown;
let failuresRemaining = 0;
const llm = (() => ({
  responses: {
    create: async (request: unknown) => {
      if (failuresRemaining-- > 0) throw new Error('Model unavailable');
      modelInput = request;
      return {
        id: 'response-1',
        output_text: JSON.stringify({
          title_text_zh: '兔子挖煤',
          summary: 'English explanation',
          summary_zh: '中文解析',
        }),
        finish_reason: 'stop',
        usage: { input_tokens: 50, output_tokens: 30 },
      };
    },
  },
  close: async () => {},
})) as unknown as Parameters<typeof enrichDailyXkcd>[2] extends { llm?: infer T } ? T : never;
process.env.CODEX_API_KEY = 'test';
const outcome = await enrichDailyXkcd(db, '2024-09-30', {
  wiki: async () => ({
    url: 'https://www.explainxkcd.com/wiki/index.php/2992',
    explanation: 'Community explanation',
  }),
  prompt: async (_rawId, input) => ({
    versionId: 'prompt-1',
    input,
    instructions: 'Explain comic',
  }),
  llm,
});
assert.equal(outcome.success, 1);
assert.equal(outcome.requests, 1);
assert.match(JSON.stringify(modelInput), /input_image/);
assert.match(JSON.stringify(modelInput), /uk_coal\.png/);
assert.ok(writes.some((sql) => sql.includes('update processed_contents')));
assert.ok(writes.some((sql) => sql.includes('update raw_articles')));
items[0]!.metadata = { xkcd: { ...official.metadata, enrichment: { status: 'success' } } };
const repeat = await enrichDailyXkcd(db, '2024-09-30', { llm });
assert.equal(repeat.reused, 1);
assert.equal(repeat.requests, 0);
items[0]!.metadata = { xkcd: official.metadata };
items.push({ ...items[0]!, id: 'pc-2', raw_id: 'raw-2' });
failuresRemaining = 1;
const beforeFailureWrites = writes.length;
const failed = await enrichDailyXkcd(db, '2024-09-30', {
  llm,
  wiki: async () => null,
  prompt: async (_rawId, input) => ({ versionId: 'prompt-1', input }),
});
assert.equal(failed.failed, 1);
assert.equal(failed.success, 1);
assert.equal(failed.requests, 2);
assert.ok(writes.length > beforeFailureWrites);
assert.equal(updatedContentIds.at(-1), 'pc-2');
const emptyDb = { query: async () => ({ rows: [] }) } as unknown as Pool;
assert.equal((await enrichDailyXkcd(emptyDb, '2024-09-30')).candidates, 0);
const briefDb = {
  query: async (sql: string) => ({
    rows: sql.includes("pc.routing = 'inspiration'")
      ? [
          {
            id: 'pc-1',
            title: 'UK Coal',
            title_zh: '英国煤炭',
            summary: 'English explanation',
            summary_zh: '中文解析',
            source: 'xkcd',
            url: 'https://xkcd.com/2992/',
            image_url: official.imageUrl,
            published_at: new Date(),
            created_at: new Date(),
            xkcd_metadata: {
              title_text: 'Original joke',
              enrichment: {
                title_text_zh: '原始笑话',
                reference_url: 'https://www.explainxkcd.com/wiki/index.php/2992',
                reference_license: 'CC BY-SA 3.0',
              },
            },
          },
          {
            id: 'pc-2',
            title: 'NASA',
            title_zh: 'NASA',
            summary: 'Space',
            summary_zh: '太空',
            source: 'NASA Image of the Day',
            url: null,
            image_url: null,
            published_at: new Date(),
            created_at: new Date(),
            xkcd_metadata: null,
          },
        ]
      : [],
  }),
} as unknown as Pool;
const brief = await getDailyBriefForDailyDate(briefDb, '2024-09-30');
assert.equal(brief.inspiration[0]?.title_text, 'Original joke');
assert.equal(brief.inspiration[0]?.title_text_zh, '原始笑话');
assert.equal(
  brief.inspiration[0]?.explain_xkcd_url,
  'https://www.explainxkcd.com/wiki/index.php/2992',
);
assert.equal(brief.inspiration[0]?.explain_xkcd_license, 'CC BY-SA 3.0');
assert.equal(Object.hasOwn(brief.inspiration[1]!, 'title_text'), false);
console.log('xkcd JSON, fallback, Wiki extraction, image request, persistence and reuse passed.');
