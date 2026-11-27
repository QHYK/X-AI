import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  isValidLibraryAssetPath,
  libraryAssetBaseUrl,
  libraryAssetUrl,
  parseLibraryId,
  parseLibraryQuery,
  parseLibraryWriteInput,
} from '../src/lib/library-contracts.js';
import {
  selectLibraryRows,
  toAdminLibraryItem,
  toPublicLibraryItem,
  type LibraryRow,
} from '../src/lib/library-contents.js';
import { validateLibraryRichText } from '../src/lib/library-format.js';

const base = 'https://assets.example.test';
const input = {
  title: '  Title  ',
  type: '文章',
  platform: 'Website',
  author: '',
  link: null,
  homepage: '',
  summary: '',
  why_recommend: '**Hello**',
  why_recommend_format: 'markdown_html' as const,
  time_cost: null,
  classic: false,
  score: { difficulty: null, originality: 3 },
  score_labels: { difficulty: null, originality: '较为原创' },
  added_at: '2024-02-29',
  tags: ['Science', 'science', 'é', 'e', 'a', 'a '],
  languages: ['zh'],
  audiences: [],
  cover_path: '/covers/中文 空格.webp',
  icon_path: null,
  featured_order: null,
};
assert.deepEqual(parseLibraryWriteInput(input), input);
assert.equal(
  parseLibraryWriteInput(
    { ...input, why_recommend: '<script>x</script>', why_recommend_format: 'legacy_html' },
    { why_recommend: '<script>x</script>', why_recommend_format: 'legacy_html' },
  ).why_recommend,
  '<script>x</script>',
);
for (const patch of [
  { title: '  ' },
  { added_at: '2024-02-30' },
  { tags: ['a', 'a'] },
  { tags: ['x'.repeat(51)] },
  { featured_order: 0 },
  { cover_path: '/../x' },
  { score: { extra: 1 } },
  { why_recommend: '<script>x</script>', why_recommend_format: 'markdown_html' },
  { why_recommend: '<span style="color:var(--x)">x</span>' },
]) {
  assert.throws(() => parseLibraryWriteInput({ ...input, ...patch }));
}
assert.throws(() => parseLibraryWriteInput({ ...input, unexpected: 1 }));
assert.throws(() => parseLibraryWriteInput({ ...input, title: undefined }));
assert.equal(
  validateLibraryRichText(
    '<blockquote style="border-left:3px solid #d7d4c8;margin:8px 0;padding-left:12px;color:#55584f">x</blockquote>',
    'legacy_html',
  ).length,
  0,
);
for (const unsafe of [
  '<span onclick="x">x</span>',
  '<a href="javascript:alert(1)">x</a>',
  '<svg><script>x</script></svg>',
  '<html><body>x</body></html>',
  '<span style="color:#fff!important">x</span>',
  '<span style="font-size:49px">x</span>',
  '<span style="color:#fff;display:none">x</span>',
  '<!-- hidden -->',
  '<input type="checkbox">',
  '<code class="user">x</code>',
])
  assert.ok(validateLibraryRichText(unsafe, 'markdown_html').length, unsafe);
assert.deepEqual(validateLibraryRichText('```html\n<script>x</script>\n```', 'markdown_html'), []);
assert.deepEqual(validateLibraryRichText('- [x] done', 'markdown_html'), []);

for (const invalid of [
  '//host/x',
  '/../x',
  '/%2e%2e/x',
  '/%252e%252e/x',
  '/a%2fb',
  '/a\\b',
  '/a?b',
  '/a#b',
]) {
  assert.equal(isValidLibraryAssetPath(invalid), false, invalid);
}
assert.equal(
  libraryAssetUrl(base, '/covers/中文 空格.webp'),
  `${base}/covers/%E4%B8%AD%E6%96%87%20%E7%A9%BA%E6%A0%BC.webp`,
);
assert.equal(libraryAssetUrl(base, '/covers/a%20b.webp'), `${base}/covers/a%20b.webp`);
const previousAssetConfig = process.env.LIBRARY_ASSET_BASE_URL;
try {
  for (const invalid of [
    'javascript:alert(1)',
    'https://user:pass@cdn.example.test',
    'https://cdn.example.test/path',
    'https://cdn.example.test/%2e',
    'https://cdn.example.test?x=1',
    'https://cdn.example.test#hash',
  ]) {
    process.env.LIBRARY_ASSET_BASE_URL = invalid;
    assert.throws(() => libraryAssetBaseUrl(), invalid);
  }
  process.env.LIBRARY_ASSET_BASE_URL = base;
  assert.equal(libraryAssetBaseUrl(), base);
} finally {
  if (previousAssetConfig === undefined) delete process.env.LIBRARY_ASSET_BASE_URL;
  else process.env.LIBRARY_ASSET_BASE_URL = previousAssetConfig;
}
for (const invalid of ['0', '-1', '2147483648', '1.5', '01', 'x'])
  assert.throws(() => parseLibraryId(invalid));
assert.equal(parseLibraryId('54'), 54);
for (const invalid of ['?limit=1', '?q=a&q=b', '?homepage=1', '?featured=true', '?cursor=x']) {
  assert.throws(() => parseLibraryQuery(`https://example.test/${invalid}`));
}
assert.deepEqual(parseLibraryQuery('https://example.test/?featured=0&homepage=true'), {
  type: undefined,
  platform: undefined,
  tag: undefined,
  featured: false,
  homepage: true,
  q: undefined,
});
assert.throws(() => parseLibraryQuery('https://example.test/?tag=x', true));

const row = (id: number, overrides: Partial<LibraryRow> = {}): LibraryRow => ({
  id,
  ...input,
  cover_path: input.cover_path,
  icon_path: null,
  why_recommend_format: 'markdown_html',
  added_at: '2024-02-29',
  created_at: new Date('2024-03-01T00:00:00Z'),
  updated_at: new Date('2024-03-01T00:00:00Z'),
  ...overrides,
});
const rows = [
  row(1, { title: 'Alpha', featured_order: 2 }),
  row(2, { title: 'Beta', featured_order: 1, added_at: '2024-03-01' }),
  row(3, { title: 'Gamma', featured_order: null }),
];
assert.deepEqual(
  selectLibraryRows(rows, { homepage: true }).map((item) => item.id),
  [2, 1],
);
assert.deepEqual(
  selectLibraryRows(rows, { homepage: false }).map((item) => item.id),
  [3],
);
assert.deepEqual(
  selectLibraryRows(rows, { q: 'alpha' }).map((item) => item.id),
  [1],
);
assert.deepEqual(
  selectLibraryRows(rows, { tag: 'Science' }).map((item) => item.id),
  [2, 3, 1],
);
assert.deepEqual(
  selectLibraryRows(rows, { tag: 'SCIENCE' }).map((item) => item.id),
  [],
);
assert.deepEqual(
  selectLibraryRows(rows, { q: 'website' }).map((item) => item.id),
  [],
);
assert.deepEqual(
  selectLibraryRows(rows, { q: 'website' }, true).map((item) => item.id),
  [2, 3, 1],
);
assert.deepEqual(
  selectLibraryRows(rows, {}).map((item) => item.id),
  [2, 3, 1],
);
const publicItem = toPublicLibraryItem(row(1), base);
assert.equal(publicItem.homepage, null);
assert.equal(publicItem.icon, `${base}/icons/notion/pen_red.svg`);
assert.deepEqual(publicItem.tags, ['Science', 'a', 'a ', 'e', 'science', 'é']);
assert.equal('cover_path' in publicItem, false);
assert.equal('created_at' in publicItem, false);
const adminItem = toAdminLibraryItem(row(1), base);
assert.equal(adminItem.homepage, '');
assert.equal(adminItem.cover_path, '/covers/中文 空格.webp');
assert.equal(adminItem.created_at, '2024-03-01T00:00:00.000Z');

const dir = await mkdtemp(path.join(os.tmpdir(), 'library-api-auth-'));
const original = {
  hash: process.env.ADMIN_PASSWORD_HASH,
  secure: process.env.ADMIN_COOKIE_SECURE,
  session: process.env.ADMIN_SESSION_DIR,
};
try {
  process.env.ADMIN_SESSION_DIR = dir;
  process.env.ADMIN_COOKIE_SECURE = 'false';
  const auth = await import('../src/lib/admin-auth.js');
  process.env.ADMIN_PASSWORD_HASH = await auth.createAdminPasswordHash('test-only');
  const adminRoute = await import('../src/app/api/admin/library/contents/route.js');
  const adminDetail = await import('../src/app/api/admin/library/contents/[id]/route.js');
  const request = (method: string, headers: Record<string, string> = {}) =>
    new Request('http://localhost:3000/ai/api/admin/library/contents', {
      method,
      headers: { host: 'localhost:3000', ...headers },
    });
  assert.equal((await adminRoute.GET(request('GET'))).status, 401);
  assert.equal(
    (await adminRoute.POST(request('POST', { origin: 'https://wrong.example' }))).status,
    401,
  );
  const token = await auth.createAdminSession();
  const cookie = auth.sessionCookie(token).split(';')[0];
  assert.equal(
    (await adminRoute.POST(request('POST', { cookie, origin: 'https://wrong.example' }))).status,
    403,
  );
  assert.equal(
    (
      await adminDetail.PUT(request('PUT', { cookie, origin: 'https://wrong.example' }), {
        params: Promise.resolve({ id: '1' }),
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await adminDetail.DELETE(request('DELETE', { cookie, origin: 'https://wrong.example' }), {
        params: Promise.resolve({ id: '1' }),
      })
    ).status,
    403,
  );
  assert.equal(
    (await adminRoute.POST(request('POST', { cookie, origin: 'http://localhost:3000' }))).status,
    415,
  );
  const invalidJson = new Request('http://localhost:3000/ai/api/admin/library/contents', {
    method: 'POST',
    headers: {
      host: 'localhost:3000',
      cookie,
      origin: 'http://localhost:3000',
      'content-type': 'application/json',
    },
    body: '{',
  });
  assert.equal((await adminRoute.POST(invalidJson)).status, 400);
  const deleteWithWrongType = new Request('http://localhost:3000/ai/api/admin/library/contents/1', {
    method: 'DELETE',
    headers: {
      host: 'localhost:3000',
      cookie,
      origin: 'http://localhost:3000',
      'content-type': 'text/plain',
    },
    body: '{}',
  });
  assert.equal(
    (await adminDetail.DELETE(deleteWithWrongType, { params: Promise.resolve({ id: '1' }) }))
      .status,
    415,
  );
  const publicRoute = await import('../src/app/api/library/contents/route.js');
  const previousLibraryUrl = process.env.LIBRARY_DATABASE_URL;
  const previousAssetBase = process.env.LIBRARY_ASSET_BASE_URL;
  try {
    process.env.LIBRARY_ASSET_BASE_URL = 'https://assets.example.test';
    delete process.env.LIBRARY_DATABASE_URL;
    assert.equal(
      (await publicRoute.GET(new Request('http://localhost:3000/ai/api/library/contents'))).status,
      503,
    );
  } finally {
    if (previousLibraryUrl === undefined) delete process.env.LIBRARY_DATABASE_URL;
    else process.env.LIBRARY_DATABASE_URL = previousLibraryUrl;
    if (previousAssetBase === undefined) delete process.env.LIBRARY_ASSET_BASE_URL;
    else process.env.LIBRARY_ASSET_BASE_URL = previousAssetBase;
  }
} finally {
  if (original.hash === undefined) delete process.env.ADMIN_PASSWORD_HASH;
  else process.env.ADMIN_PASSWORD_HASH = original.hash;
  if (original.secure === undefined) delete process.env.ADMIN_COOKIE_SECURE;
  else process.env.ADMIN_COOKIE_SECURE = original.secure;
  if (original.session === undefined) delete process.env.ADMIN_SESSION_DIR;
  else process.env.ADMIN_SESSION_DIR = original.session;
  await rm(dir, { recursive: true, force: true });
}
console.log('Library API contract, format, resource and auth offline tests passed.');
