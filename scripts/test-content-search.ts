import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { PgDialect } from 'drizzle-orm/pg-core';
import {
  contentSearchMatches,
  contentSearchPattern,
  searchProcessedContents,
} from '../src/lib/content-search.js';
import { highlightKeyword, safeArticleUrl } from '../src/app/(admin)/search/search-ui.js';
import { GET } from '../src/app/api/admin/search/route.js';

assert.equal(contentSearchPattern('A%_\\B'), '%A\\%\\_\\\\B%');
const dialect = new PgDialect();
const compiled = dialect.sqlToQuery(contentSearchMatches("美联储' OR 1=1 --"));
assert.match(compiled.sql, /with matched_events as/);
assert.match(compiled.sql, /publication_status = 'published'/);
assert.match(compiled.sql, /join event_review_items eri on eri.id = e.event_review_item_id/);
assert.match(compiled.sql, /join event_group_items egi on egi.event_group_id = eri.event_group_id/);
assert.match(compiled.sql, /with matched_events as/);
assert.match(compiled.sql, /matched_company_groups as/);
assert.match(compiled.sql, /join company_group_items gi on gi.company_group_id=g.id and gi.active/);
assert.match(compiled.sql, /not exists/);
assert.match(compiled.sql, /union all/);
assert.doesNotMatch(compiled.sql, /pc\.event_id|display_rank/);
assert.equal(compiled.params.filter((value) => value === "%美联储' OR 1=1 --%").length, 6);
assert.equal(compiled.params.filter((value) => value === '\\').length, 6);

const queries: string[] = [];
const db = {
  async execute(query: Parameters<typeof dialect.sqlToQuery>[0]) {
    const rendered = dialect.sqlToQuery(query);
    queries.push(rendered.sql);
    if (rendered.sql.includes('count(*)::integer')) return { rows: [{ total: 65 }] };
    assert.match(rendered.sql, /order by daily_date desc, created_at desc, type asc, id desc/);
    assert.equal(rendered.params.at(-2), 30);
    assert.equal(rendered.params.at(-1), 30);
    return {
      rows: Array.from({ length: 30 }, (_, index) => ({ type: 'event', id: String(index) })),
    };
  },
} as unknown as Parameters<typeof searchProcessedContents>[2];
const result = await searchProcessedContents(' 美联储 ', 2, db);
assert.equal(result.items.length, 30);
assert.deepEqual(result.pagination, { page: 2, pageSize: 30, total: 65, totalPages: 3 });
assert.equal(queries.length, 2);
assert.ok(queries.every((query) => query.includes('not exists')));
await assert.rejects(searchProcessedContents('', 1, db), RangeError);

assert.equal(safeArticleUrl('javascript:alert(1)'), null);
assert.equal(safeArticleUrl('https://example.com/a'), 'https://example.com/a');
assert.equal(highlightKeyword(null, '美联储'), '—');
assert.equal(
  new URL('./api/admin/search', 'https://example.com/ai/search').pathname,
  '/ai/api/admin/search',
);
assert.equal(existsSync('src/app/(admin)/dashboard/search/page.tsx'), false);
const pageSource = readFileSync('src/app/(admin)/search/page.tsx', 'utf8');
assert.match(pageSource, /requireAdminPageSession\(\)/);
assert.match(pageSource, /layoutStyles\.contentHeader/);
const clientSource = readFileSync('src/app/(admin)/search/search-client.tsx', 'utf8');
const columns = ['Type', 'Source Name', 'Daily Date', 'Title', 'Summary', 'URL'];
for (let index = 1; index < columns.length; index++) {
  assert.ok(
    clientSource.indexOf(`<th>${columns[index - 1]}</th>`) <
      clientSource.indexOf(`<th>${columns[index]}</th>`),
  );
}
assert.match(clientSource, /key=\{`\$\{item\.type\}:\$\{item\.id\}`\}/);
const css = readFileSync('src/app/(admin)/search/search.module.css', 'utf8');
assert.match(css, /overflow-x: auto/);
assert.match(css, /white-space: nowrap/);

const unauthorized = await GET(new Request('http://localhost/api/admin/search?q=abc'));
assert.equal(unauthorized.status, 401);
console.log('Content search union, membership, pagination, UI, and authentication checks passed.');
