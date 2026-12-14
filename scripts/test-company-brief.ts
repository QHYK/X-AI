import assert from 'node:assert/strict';
import { getDailyBriefForDailyDate } from '../src/lib/daily-brief.js';

const date = '2026-12-14';
const members = [
  {
    group_id: 'group-1',
    id: 'article-new',
    rank: 0,
    title: 'New',
    title_zh: '新',
    summary: 'New report',
    summary_zh: '新报道',
    category: 'Company',
    source: 'Same Source',
    url: 'https://example.com/new',
    image_url: 'https://example.com/new.jpg',
    published_at: '2026-12-14T10:00:00Z',
    created_at: '2026-12-14T10:05:00Z',
    routing: 'digest',
    daily_date: date,
    stage1_status: 'selected',
    contentLength: 0,
    hasFullContent: false,
  },
  {
    group_id: 'group-1',
    id: 'article-old',
    rank: 0,
    title: 'Old',
    title_zh: '旧',
    summary: 'Old report',
    summary_zh: '旧报道',
    category: 'Company',
    source: 'Same Source',
    url: 'https://example.com/old',
    image_url: null,
    published_at: '2026-12-14T09:00:00Z',
    created_at: '2026-12-14T09:05:00Z',
    routing: 'digest',
    daily_date: date,
    stage1_status: 'selected',
    contentLength: 0,
    hasFullContent: false,
  },
];

async function brief(groupStatus: 'published' | 'fallback', routing = 'digest') {
  const pool = {
    async query(statement: string) {
      if (statement.includes('from company_group_snapshots s'))
        return { rows: [{ id: 'snapshot-1', publication_status: 'published' }] };
      if (statement.includes('from company_groups g'))
        return {
          rows: [
            {
              id: 'group-1',
              rank: 1,
              title: 'Company News',
              title_zh: '公司新闻',
              summary: 'Two reports',
              summary_zh: '两篇报道',
              publication_status: groupStatus,
              created_at: '2026-12-14T11:00:00Z',
            },
          ],
        };
      if (statement.includes('from company_group_items gi'))
        return { rows: members.map((member) => ({ ...member, routing })) };
      if (
        statement.includes('from processed_contents pc') &&
        statement.includes("pc.routing = 'digest'")
      )
        return {
          rows: routing === 'digest' ? members.map((member) => ({ ...member, rank: 1 })) : [],
        };
      return { rows: [] };
    },
  } as unknown as Parameters<typeof getDailyBriefForDailyDate>[0];
  return getDailyBriefForDailyDate(pool, date);
}

const published = (await brief('published')).digests.Company;
assert.equal(published.length, 1);
assert.equal(published[0]!.type, 'company_group');
assert.equal(published[0]!.url, null);
assert.equal(published[0]!.imageUrl, 'https://example.com/new.jpg');
assert.deepEqual(published[0]!.sources, [
  { source: 'Same Source', url: 'https://example.com/new' },
  { source: 'Same Source', url: 'https://example.com/old' },
]);

const fallback = (await brief('fallback')).digests.Company;
assert.deepEqual(
  fallback.map((item) => item.id),
  ['article-new', 'article-old'],
);
assert.ok(fallback.every((item) => item.rank === 1 && !item.type));

const invalid = (await brief('published', 'event')).digests.Company;
assert.equal(invalid.length, 0);
console.log('Company Brief publication, source links, image and fallback checks passed.');
