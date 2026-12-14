import assert from 'node:assert/strict';
import type { Pool } from 'pg';
import { fetchDiscoveryArticle } from '../src/discovery/fetch-content.js';
import { generateReadMoreSummary } from '../src/lib/read-more.js';
import {
  fetchReadMoreArticle,
  selectReadMoreFirecrawlKeys,
} from '../src/lib/read-more-firecrawl.js';

const names = ['FIRECRAWL_API_KEY', 'FIRECRAWL_API_KEY_2', 'FIRECRAWL_API_KEY_3'] as const;
const environment = (suffix: string) => ({
  FIRECRAWL_API_KEY: `primary-${suffix}`,
  FIRECRAWL_API_KEY_2: `second-${suffix}`,
  FIRECRAWL_API_KEY_3: `third-${suffix}`,
});
const date = (iso: string) => new Date(iso);
const selected = (iso: string, env = environment('selection')) =>
  selectReadMoreFirecrawlKeys(date(iso), env);
const order = (iso: string, env = environment('selection')) =>
  selected(iso, env).keys.map((key) => key.keyName);

for (const [iso, expected] of [
  ['2026-01-01T04:00:00Z', names],
  ['2026-01-10T04:00:00Z', names],
  ['2026-01-11T04:00:00Z', [names[1], names[2], names[0]]],
  ['2026-01-20T04:00:00Z', [names[1], names[2], names[0]]],
  ['2026-01-21T04:00:00Z', [names[2], names[0], names[1]]],
  ['2026-01-31T15:59:59Z', [names[2], names[0], names[1]]],
  ['2026-01-31T16:00:00Z', names],
  ['2025-02-28T15:59:59Z', [names[2], names[0], names[1]]],
  ['2025-02-28T16:00:00Z', names],
  ['2024-02-29T15:59:59Z', [names[2], names[0], names[1]]],
  ['2024-02-29T16:00:00Z', names],
  ['2026-02-10T16:00:00Z', [names[1], names[2], names[0]]],
  ['2026-02-20T16:00:00Z', [names[2], names[0], names[1]]],
] as const)
  assert.deepEqual(order(iso), expected, iso);

assert.deepEqual(
  order('2026-01-11T04:00:00Z', {
    ...environment('missing'),
    FIRECRAWL_API_KEY_2: ' ',
  }),
  [names[2], names[0]],
);
assert.deepEqual(
  order('2026-01-21T04:00:00Z', {
    ...environment('duplicate'),
    FIRECRAWL_API_KEY_3: 'primary-duplicate',
  }),
  [names[2], names[1]],
);
assert.deepEqual(order('2026-01-21T04:00:00Z', environment('empty')).length, 3);

const articleUrl = 'https://example.com/article';
const authorization = (init?: RequestInit) =>
  new Headers(init?.headers).get('Authorization')?.replace(/^Bearer /, '') ?? '';
const success = () =>
  Response.json({ success: true, data: { markdown: 'Article text. '.repeat(30) } });
const quota = () =>
  Response.json(
    { success: false, error: 'Payment Required: Insufficient credits' },
    { status: 402 },
  );
const logs: unknown[][] = [];
const originalInfo = console.info;
const originalWarn = console.warn;
const originalError = console.error;
for (const level of ['info', 'warn', 'error'] as const)
  console[level] = (...args) => {
    logs.push(args);
  };

try {
  const firstEnv = environment('first');
  const firstAttempts: string[] = [];
  const firstFetch: typeof fetch = async (_input, init) => {
    const key = authorization(init);
    firstAttempts.push(key);
    return key === firstEnv.FIRECRAWL_API_KEY_2 ? quota() : success();
  };
  assert.equal(
    (
      await fetchReadMoreArticle(articleUrl, {
        now: date('2026-01-11T04:00:00Z'),
        environment: firstEnv,
        fetchImpl: firstFetch,
      })
    ).status,
    'success',
  );
  assert.deepEqual(firstAttempts, [firstEnv.FIRECRAWL_API_KEY_2, firstEnv.FIRECRAWL_API_KEY_3]);
  firstAttempts.length = 0;
  assert.equal(
    (
      await fetchReadMoreArticle(articleUrl, {
        now: date('2026-01-11T04:00:00Z'),
        environment: firstEnv,
        fetchImpl: firstFetch,
      })
    ).status,
    'success',
  );
  assert.deepEqual(
    firstAttempts,
    [firstEnv.FIRECRAWL_API_KEY_2, firstEnv.FIRECRAWL_API_KEY_3],
    'Later requests retry the preferred key; exhaustion is not cached',
  );

  const secondEnv = environment('second');
  const secondAttempts: string[] = [];
  assert.equal(
    (
      await fetchReadMoreArticle(articleUrl, {
        now: date('2026-01-21T04:00:00Z'),
        environment: secondEnv,
        fetchImpl: async (_input, init) => {
          const key = authorization(init);
          secondAttempts.push(key);
          return key === secondEnv.FIRECRAWL_API_KEY_2 ? success() : quota();
        },
      })
    ).status,
    'success',
  );
  assert.deepEqual(secondAttempts, [
    secondEnv.FIRECRAWL_API_KEY_3,
    secondEnv.FIRECRAWL_API_KEY,
    secondEnv.FIRECRAWL_API_KEY_2,
  ]);

  const allEnv = environment('all');
  const allAttempts: string[] = [];
  const allFetch: typeof fetch = async (_input, init) => {
    allAttempts.push(authorization(init));
    return quota();
  };
  const exhausted = await fetchReadMoreArticle(articleUrl, {
    now: date('2026-01-01T04:00:00Z'),
    environment: allEnv,
    fetchImpl: allFetch,
  });
  assert.equal(exhausted.status, 'error');
  assert.match(exhausted.error ?? '', /exhausted their credits/);
  assert.deepEqual(allAttempts, [
    allEnv.FIRECRAWL_API_KEY,
    allEnv.FIRECRAWL_API_KEY_2,
    allEnv.FIRECRAWL_API_KEY_3,
  ]);
  allAttempts.length = 0;
  assert.equal(
    (
      await fetchReadMoreArticle(articleUrl, {
        now: date('2026-01-01T04:00:00Z'),
        environment: allEnv,
        fetchImpl: allFetch,
      })
    ).status,
    'error',
  );
  assert.deepEqual(
    allAttempts,
    [allEnv.FIRECRAWL_API_KEY, allEnv.FIRECRAWL_API_KEY_2, allEnv.FIRECRAWL_API_KEY_3],
    'Each request tries its own available keys',
  );
  allAttempts.length = 0;
  assert.equal(
    (
      await fetchReadMoreArticle(articleUrl, {
        now: date('2026-02-01T04:00:00Z'),
        environment: allEnv,
        fetchImpl: async (_input, init) => {
          allAttempts.push(authorization(init));
          return success();
        },
      })
    ).status,
    'success',
  );
  assert.deepEqual(allAttempts, [allEnv.FIRECRAWL_API_KEY], 'Month change preserves date ordering');

  const duplicateEnv = {
    FIRECRAWL_API_KEY: 'duplicate-test',
    FIRECRAWL_API_KEY_2: 'duplicate-test',
    FIRECRAWL_API_KEY_3: ' ',
  };
  const duplicateAttempts: string[] = [];
  assert.equal(
    (
      await fetchReadMoreArticle(articleUrl, {
        now: date('2026-03-11T04:00:00Z'),
        environment: duplicateEnv,
        fetchImpl: async (_input, init) => {
          duplicateAttempts.push(authorization(init));
          return quota();
        },
      })
    ).status,
    'error',
  );
  assert.deepEqual(duplicateAttempts, ['duplicate-test']);

  for (const [status, body] of [
    [429, { error: 'Rate limit exceeded' }],
    [500, { error: 'Insufficient credits (untrusted text)' }],
    [400, { error: 'Target site failed' }],
  ] as const) {
    const attempts: string[] = [];
    const result = await fetchReadMoreArticle(articleUrl, {
      now: date('2026-04-11T04:00:00Z'),
      environment: environment(`nonquota-${status}`),
      fetchImpl: async (_input, init) => {
        attempts.push(authorization(init));
        return Response.json(body, { status });
      },
    });
    assert.equal(result.status, 'error');
    assert.equal(attempts.length, 1, `HTTP ${status} must not rotate`);
  }
  let networkAttempts = 0;
  assert.equal(
    (
      await fetchReadMoreArticle(articleUrl, {
        now: date('2026-04-11T04:00:00Z'),
        environment: environment('network'),
        fetchImpl: async () => {
          networkAttempts++;
          throw new Error('network failure');
        },
      })
    ).status,
    'error',
  );
  assert.equal(networkAttempts, 1);

  let missingRequests = 0;
  const missing = await fetchReadMoreArticle(articleUrl, {
    now: date('2026-05-21T04:00:00Z'),
    environment: {},
    fetchImpl: async () => {
      missingRequests++;
      return success();
    },
  });
  assert.equal(missing.status, 'error');
  assert.match(missing.error ?? '', /not configured/);
  assert.equal(missingRequests, 0);
  assert.ok(!JSON.stringify(logs).includes('primary-'), 'Logs must not contain credentials');
  assert.ok(logs.some((entry) => JSON.stringify(entry).includes('HTTP 402 Payment Required')));
} finally {
  console.info = originalInfo;
  console.warn = originalWarn;
  console.error = originalError;
}

let directAuthorization = '';
const direct = await fetchDiscoveryArticle(articleUrl, {
  apiKey: 'direct-test-key',
  fetchImpl: async (_input, init) => {
    directAuthorization = authorization(init);
    return success();
  },
});
assert.equal(direct.status, 'success');
assert.equal(directAuthorization, 'direct-test-key', 'Other Firecrawl callers keep their own key');

const cachedPool = {
  async query(statement: string) {
    assert.match(statement, /from content_read_more/);
    return { rows: [{ summaryZh: 'Cached summary' }] };
  },
} as unknown as Pool;
assert.deepEqual(
  await generateReadMoreSummary(cachedPool, '00000000-0000-4000-8000-000000000001', {
    fetchDocument: async () => {
      throw new Error('Cache hit must not fetch');
    },
    generate: async () => {
      throw new Error('Cache hit must not call LLM');
    },
  }),
  { status: 'success', summary_zh: 'Cached summary' },
);
console.log('Read More Firecrawl quota rotation, cache, and isolation checks passed.');
