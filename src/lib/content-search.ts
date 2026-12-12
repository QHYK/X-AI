import { sql } from 'drizzle-orm';
import { getDatabase, type Database } from '@/db/index.js';

export const CONTENT_SEARCH_PAGE_SIZE = 30;

export type ContentSearchItem = {
  type: 'event' | 'event_candidate' | 'digest' | 'long_form' | 'inspiration';
  id: string;
  title_zh: string | null;
  summary_zh: string | null;
  daily_date: string;
  url: string | null;
  source_name: string | null;
  category: string | null;
};

export function contentSearchPattern(keyword: string): string {
  return `%${keyword.replace(/[\\%_]/g, '\\$&')}%`;
}

/** Matched published Events are also the only Events allowed to hide member articles. */
export function contentSearchMatches(keyword: string) {
  const pattern = contentSearchPattern(keyword);
  return sql`
    with matched_events as (
      select e.id, e.event_date, e.created_at, e.title_zh, e.summary_zh,
             e.event_review_item_id
      from events e
      where e.publication_status = 'published'
        and (e.title_zh ilike ${pattern} escape ${'\\'}
          or e.summary_zh ilike ${pattern} escape ${'\\'})
    ), matches as (
      select 'event'::text as type, e.id, e.title_zh, e.summary_zh,
             e.event_date as daily_date, e.created_at,
             null::text as url, null::text as source_name, null::text as category
      from matched_events e
      union all
      select case when pc.routing = 'event' then 'event_candidate' else pc.routing end as type,
             pc.id, pc.title_zh, pc.summary_zh, pc.daily_date, pc.created_at,
             ra.url, s.name as source_name, pc.category
      from processed_contents pc
      join raw_articles ra on ra.id = pc.raw_article_id
      join sources s on s.id = ra.source_id
      where (pc.title_zh ilike ${pattern} escape ${'\\'}
        or pc.summary_zh ilike ${pattern} escape ${'\\'})
        and not exists (
          select 1
          from matched_events e
          join event_review_items eri on eri.id = e.event_review_item_id
          join event_group_items egi on egi.event_group_id = eri.event_group_id
          where egi.processed_content_id = pc.id
        )
    )`;
}

export async function searchProcessedContents(
  keyword: string,
  page: number,
  db: Database = getDatabase(),
) {
  const trimmed = keyword.trim();
  if (!trimmed || trimmed.length > 200 || !Number.isSafeInteger(page) || page < 1) {
    throw new RangeError('Invalid content search parameters.');
  }
  const offset = (page - 1) * CONTENT_SEARCH_PAGE_SIZE;
  if (!Number.isSafeInteger(offset)) throw new RangeError('Invalid content search page.');
  const matches = contentSearchMatches(trimmed);
  const [pageResult, totalResult] = await Promise.all([
    db.execute(sql`${matches}
      select type, id, title_zh, summary_zh, to_char(daily_date, 'YYYY-MM-DD') as daily_date,
             url, source_name, category
      from matches
      order by daily_date desc, created_at desc, type asc, id desc
      limit ${CONTENT_SEARCH_PAGE_SIZE} offset ${offset}`),
    db.execute(sql`${matches} select count(*)::integer as total from matches`),
  ]);
  const total = Number(totalResult.rows[0]?.total ?? 0);
  return {
    items: pageResult.rows as ContentSearchItem[],
    pagination: {
      page,
      pageSize: CONTENT_SEARCH_PAGE_SIZE,
      total,
      totalPages: Math.ceil(total / CONTENT_SEARCH_PAGE_SIZE),
    },
  };
}
