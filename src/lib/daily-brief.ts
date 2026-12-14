import { readMoreAvailabilitySql } from './read-more-eligibility.js';
/**
 * Daily Brief 的数据库组合层。
 *
 * 复用同一查询规则提供 API 与 Dashboard 所需的最终展示内容，并在传入 Daily scope 时按原始采集输入归属。
 */
import type { Pool } from 'pg';
import type { ShanghaiDayRange } from './brief-date.js';
import { resolveDailyScope, type DailyScope } from './daily-scope.js';
import { LONG_FORM_DISPLAY_CUTOFF } from './ranking-config.js';

export type DailyBriefQueryable = Pick<Pool, 'query'>;

export const DIGEST_CATEGORY_KEYS = [
  'Finance & Economy',
  'Technology',
  'Science',
  'Policy',
  'Company',
  'General',
] as const;

export type BriefEventSource = {
  source: string;
  title: string;
  url: string | null;
};

export type BriefEvent = {
  id: string;
  rank: number;
  event_date: string;
  created_at: string;
  title: string;
  title_zh: string;
  summary: string;
  summary_zh: string;
  tags: string[];
  tags_zh: string[];
  entities: string[];
  entities_zh: string[];
  source_perspectives: unknown;
  sources: BriefEventSource[];
  external_context: unknown | null;
};

export type BriefContentItem = {
  id: string;
  rank: number;
  title: string;
  title_zh: string | null;
  summary: string | null;
  summary_zh: string | null;
  source: string;
  url: string | null;
  published_at: string | null;
  created_at: string;
  has_full_content: boolean;
  contentLength: number;
};

export type BriefDigestItem = BriefContentItem & {
  imageUrl: string | null;
  type?: 'company_group';
  sources?: Array<{ source: string; url: string | null }>;
};

export type BriefInspirationItem = Omit<
  BriefContentItem,
  'rank' | 'has_full_content' | 'contentLength'
> & {
  image_url: string | null;
  title_text?: string | null;
  title_text_zh?: string | null;
  explain_xkcd_url?: string | null;
  explain_xkcd_license?: string | null;
};

export type DailyBriefResponse = {
  date: string;
  /** Published is authoritative; partial is a draft-only fallback, never a mixed set. */
  events_status: 'published' | 'partial' | 'empty';
  events: BriefEvent[];
  digests: Record<string, BriefDigestItem[]>;
  long_form: BriefContentItem[];
  inspiration: BriefInspirationItem[];
  meta: {
    timezone: 'Asia/Shanghai';
    date_basis: 'workflow_daily_date';
    generated_at: string;
    event_count: number;
    digest_count: number;
    digest_count_by_category: Record<string, number>;
    long_form_count: number;
    inspiration_count: number;
  };
};

type EventRow = {
  id: string;
  rank: number;
  event_date: string;
  created_at: Date | string;
  title: string;
  title_zh: string;
  summary: string;
  summary_zh: string;
  tags: string[] | null;
  tags_zh: string[] | null;
  entities: string[] | null;
  entities_zh: string[] | null;
  source_perspectives: unknown;
  external_context: unknown | null;
};

type EventSourceRow = {
  event_id: string;
  source: string;
  title: string;
  url: string | null;
};

type ContentRow = {
  id: string;
  rank: number;
  title: string;
  title_zh: string | null;
  summary: string | null;
  summary_zh: string | null;
  category: string;
  source: string;
  url: string | null;
  published_at: Date | string | null;
  created_at: Date | string;
  hasFullContent: boolean;
  contentLength: number;
};

type InspirationRow = Omit<ContentRow, 'rank' | 'category' | 'hasFullContent' | 'contentLength'> & {
  image_url: string | null;
  xkcd_metadata: Record<string, unknown> | null;
};

/**
 * 读取一个 Brief 的 Events、Digest、Long-form 与 Inspiration。
 */
export async function getDailyBrief(
  pool: DailyBriefQueryable,
  range: ShanghaiDayRange,
): Promise<DailyBriefResponse> {
  const [eventResult, digests, longForm, inspiration] = await Promise.all([
    loadEvents(pool, range),
    loadDigestItems(pool, range),
    loadLongFormItems(pool, range),
    loadInspirationItems(pool, range),
  ]);
  const digestCountByCategory = countDigestsByCategory(digests);

  return {
    date: range.date,
    events: eventResult.events,
    events_status: eventResult.status,
    digests,
    long_form: longForm,
    inspiration,
    meta: {
      timezone: 'Asia/Shanghai',
      date_basis: 'workflow_daily_date',
      generated_at: new Date().toISOString(),
      event_count: eventResult.events.length,
      digest_count: Object.values(digests).reduce((sum, items) => sum + items.length, 0),
      digest_count_by_category: digestCountByCategory,
      long_form_count: longForm.length,
      inspiration_count: inspiration.length,
    },
  };
}

/** 以固定 Daily scope 读取 Brief，是正式 Daily attribution 的首选入口。 */
export function getDailyBriefForDailyScope(
  pool: DailyBriefQueryable,
  scope: DailyScope,
): Promise<DailyBriefResponse> {
  return getDailyBrief(pool, {
    date: scope.dailyDate,
    startUtc: new Date(scope.startAt),
    endUtc: new Date(scope.endAt),
  });
}

export function getDailyBriefForDailyDate(
  pool: DailyBriefQueryable,
  dailyDate: string,
): Promise<DailyBriefResponse> {
  return getDailyBriefForDailyScope(pool, resolveDailyScope(dailyDate));
}

async function loadEvents(
  pool: DailyBriefQueryable,
  range: ShanghaiDayRange,
): Promise<{ events: BriefEvent[]; status: DailyBriefResponse['events_status'] }> {
  // Daily ownership comes from the published Stage 4 run, not the event's own date.
  const publishedResult = await pool.query<EventRow>(
    `
      select
        events.id,
        coalesce(events.display_rank, events.ai_rank) as rank,
        to_char(events.event_date, 'YYYY-MM-DD') as event_date,
        events.created_at,
        events.title,
        events.title_zh,
        events.summary,
        events.summary_zh,
        events.tags,
        events.tags_zh,
        events.entities,
        events.entities_zh,
        events.source_perspectives,
        events.external_context
      from events
      join stage4_runs on stage4_runs.id = events.stage4_run_id
      where stage4_runs.daily_date = $1::date
        and events.publication_status = 'published'
        and coalesce(events.display_rank, events.ai_rank) is not null
      order by coalesce(events.display_rank, events.ai_rank) asc, events.created_at asc, events.id asc
    `,
    [range.date],
  );

  if (publishedResult.rows.length > 0) {
    return { events: await attachEventSources(pool, publishedResult.rows), status: 'published' };
  }

  const fallbackRun = await pool.query<{ id: string }>(
    `select id from stage4_runs
      where daily_date = $1::date and status in ('running', 'partial')
      order by created_at desc, id desc limit 1`,
    [range.date],
  );
  const stage4RunId = fallbackRun.rows[0]?.id;
  if (!stage4RunId) return { events: [], status: 'empty' };
  const draftResult = await pool.query<EventRow>(
    `select events.id, coalesce(events.display_rank, events.ai_rank) as rank,
        to_char(events.event_date, 'YYYY-MM-DD') as event_date, events.created_at,
        events.title, events.title_zh, events.summary, events.summary_zh, events.tags,
        events.tags_zh, events.entities, events.entities_zh, events.source_perspectives,
        events.external_context
      from events
      where events.stage4_run_id = $1::uuid
        and events.publication_status = 'draft'
        and exists (select 1 from stage4_runs r where r.id=events.stage4_run_id
          and (r.selection_snapshot is null or (
            r.selection_snapshot->>'status' in ('success', 'fallback', 'skipped')
            and exists (select 1 from event_review_items eri where eri.id=events.event_review_item_id
              and eri.review_run_id=r.review_run_id and eri.daily_date=r.daily_date
              and r.selection_snapshot->'selected_ids' ? eri.event_group_id::text))))
        and coalesce(events.display_rank, events.ai_rank) is not null
      order by coalesce(events.display_rank, events.ai_rank) asc, events.created_at asc, events.id asc`,
    [stage4RunId],
  );
  if (draftResult.rows.length === 0) return { events: [], status: 'empty' };
  return { events: await attachEventSources(pool, draftResult.rows), status: 'partial' };
}

async function attachEventSources(
  pool: DailyBriefQueryable,
  rows: EventRow[],
): Promise<BriefEvent[]> {
  const eventIds = rows.map((row) => row.id);
  const sourcesByEventId = await loadEventSources(pool, eventIds);

  return rows.map((row) => ({
    id: row.id,
    rank: row.rank,
    event_date: row.event_date,
    created_at: toIsoString(row.created_at) ?? '',
    title: row.title,
    title_zh: row.title_zh,
    summary: row.summary,
    summary_zh: row.summary_zh,
    tags: row.tags ?? [],
    tags_zh: row.tags_zh ?? [],
    entities: row.entities ?? [],
    entities_zh: row.entities_zh ?? [],
    source_perspectives: row.source_perspectives,
    sources: sourcesByEventId.get(row.id) ?? [],
    external_context: row.external_context,
  }));
}

async function loadEventSources(
  pool: DailyBriefQueryable,
  eventIds: string[],
): Promise<Map<string, BriefEventSource[]>> {
  const sourcesByEventId = new Map<string, BriefEventSource[]>();
  if (eventIds.length === 0) {
    return sourcesByEventId;
  }

  const result = await pool.query<EventSourceRow>(
    `
      select
        events.id as event_id,
        s.name as source,
        ra.title,
        ra.url
      from events
      join event_review_items eri on eri.id = events.event_review_item_id
      join event_group_items egi on egi.event_group_id = eri.event_group_id
      join processed_contents pc on pc.id = egi.processed_content_id
      join raw_articles ra on ra.id = pc.raw_article_id
      join sources s on s.id = ra.source_id
      where events.id = any($1::uuid[])
      order by events.id asc, ra.published_at asc nulls last, s.name asc, pc.id asc
    `,
    [eventIds],
  );

  for (const row of result.rows) {
    const existing = sourcesByEventId.get(row.event_id) ?? [];
    existing.push({
      source: row.source,
      title: row.title,
      url: row.url,
    });
    sourcesByEventId.set(row.event_id, existing);
  }

  return sourcesByEventId;
}

async function loadDigestItems(
  pool: DailyBriefQueryable,
  range: ShanghaiDayRange,
): Promise<Record<string, BriefDigestItem[]>> {
  const result = await pool.query<ContentRow & { image_url: string | null }>(
    `
      select
        pc.id,
        coalesce(pc.display_rank, pc.ai_rank) as rank,
        ra.title,
        pc.title_zh,
        pc.summary,
        pc.summary_zh,
        pc.category,
        s.name as source,
        ra.url,
        ra.image_url,
        ra.published_at,
        pc.created_at,
        char_length(coalesce(nullif(ra.full_content_text, ''), nullif(ra.content_text, ''), '')) as "contentLength",
        ${readMoreAvailabilitySql()} as "hasFullContent"
      from processed_contents pc
      join raw_articles ra on ra.id = pc.raw_article_id
      join sources s on s.id = ra.source_id
      left join content_read_more crm on crm.content_id = pc.id
      where pc.routing = 'digest'
        and coalesce(pc.display_rank, pc.ai_rank) is not null
        and pc.daily_date = $1::date
      order by pc.category asc, coalesce(pc.display_rank, pc.ai_rank) asc, pc.created_at asc, pc.id asc
    `,
    [range.date],
  );

  const digests = createEmptyDigests();
  for (const row of result.rows) {
    digests[row.category] ??= [];
    digests[row.category].push({
      ...toBriefContentItem(row),
      imageUrl: normalizeDigestImageUrl(row.image_url),
    });
  }

  const company = await loadCompanyDigestPresentation(pool, range.date);
  if (company.suppressedIds.size) {
    digests.Company = digests.Company.filter((item) => !company.suppressedIds.has(item.id));
    digests.Company.push(...company.items);
    digests.Company.sort(
      (a, b) =>
        a.rank - b.rank ||
        (b.published_at ?? '').localeCompare(a.published_at ?? '') ||
        b.created_at.localeCompare(a.created_at) ||
        b.id.localeCompare(a.id),
    );
  }

  return digests;
}

async function loadCompanyDigestPresentation(pool: DailyBriefQueryable, dailyDate: string) {
  const suppressedIds = new Set<string>();
  const items: BriefDigestItem[] = [];
  const snapshot = await pool.query<{ id: string; publication_status: string }>(
    `
    select s.id,s.publication_status from company_group_snapshots s
    where s.daily_date=$1::date and s.stage2_run_id=(
      select id from pipeline_runs where daily_date=$1::date and step='stage2'
      order by started_at desc,id desc limit 1)
    order by s.created_at desc,s.id desc limit 1`,
    [dailyDate],
  );
  if (!snapshot.rows[0]) return { suppressedIds, items };
  const groups = await pool.query<{
    id: string;
    rank: number;
    title: string | null;
    title_zh: string | null;
    summary: string | null;
    summary_zh: string | null;
    publication_status: string;
    created_at: Date | string;
  }>(
    `
    select g.id,coalesce(rep.display_rank,rep.ai_rank,g.display_rank,g.ai_rank) as rank,
      g.title,g.title_zh,g.summary,g.summary_zh,g.publication_status,g.created_at
    from company_groups g
    left join processed_contents rep on rep.id=g.representative_content_id
    where g.snapshot_id=$1::uuid and g.ai_rank is not null
    order by rank,g.id`,
    [snapshot.rows[0].id],
  );
  if (!groups.rows.length) return { suppressedIds, items };
  const members = await pool.query<
    ContentRow & {
      group_id: string;
      image_url: string | null;
      routing: string;
      daily_date: string;
      stage1_status: string;
    }
  >(
    `
    select gi.company_group_id as group_id, pc.id,
      coalesce(pc.display_rank,pc.ai_rank,0) as rank,
      ra.title,pc.title_zh,pc.summary,pc.summary_zh,pc.category,
      s.name as source,ra.url,ra.image_url,ra.published_at,pc.created_at,
      pc.routing,pc.daily_date::text,ra.stage1_status,
      char_length(coalesce(nullif(ra.full_content_text, ''), nullif(ra.content_text, ''), '')) as "contentLength",
      ${readMoreAvailabilitySql()} as "hasFullContent"
    from company_group_items gi
    join processed_contents pc on pc.id=gi.processed_content_id
    join raw_articles ra on ra.id=pc.raw_article_id
    join sources s on s.id=ra.source_id
    left join content_read_more crm on crm.content_id=pc.id
    where gi.company_group_id=any($1::uuid[]) and gi.active
    order by ra.published_at desc nulls last,pc.created_at desc,pc.id desc`,
    [groups.rows.map((group) => group.id)],
  );
  for (const group of groups.rows) {
    const groupMembers = members.rows.filter((member) => member.group_id === group.id);
    const valid = groupMembers.filter(
      (member) =>
        member.daily_date === dailyDate &&
        member.routing === 'digest' &&
        member.category === 'Company' &&
        member.stage1_status === 'selected',
    );
    for (const member of valid) suppressedIds.add(member.id);
    const rank = group.rank;
    if (
      snapshot.rows[0].publication_status === 'published' &&
      group.publication_status === 'published' &&
      groupMembers.length === valid.length &&
      valid.length >= 2 &&
      group.title &&
      group.title_zh &&
      group.summary &&
      group.summary_zh
    ) {
      items.push({
        id: group.id,
        type: 'company_group',
        rank,
        title: group.title,
        title_zh: group.title_zh,
        summary: group.summary,
        summary_zh: group.summary_zh,
        source: '',
        url: null,
        published_at: null,
        created_at: toIsoString(group.created_at) ?? '',
        has_full_content: false,
        contentLength: 0,
        imageUrl:
          valid.map((member) => normalizeDigestImageUrl(member.image_url)).find(Boolean) ?? null,
        sources: valid.map((member) => ({ source: member.source, url: member.url })),
      });
    } else {
      for (const member of valid)
        items.push({
          ...toBriefContentItem({ ...member, rank }),
          imageUrl: normalizeDigestImageUrl(member.image_url),
        });
    }
  }
  return { suppressedIds, items };
}

async function loadLongFormItems(
  pool: DailyBriefQueryable,
  range: ShanghaiDayRange,
): Promise<BriefContentItem[]> {
  const result = await pool.query<ContentRow>(
    `
      select
        pc.id,
        coalesce(pc.display_rank, pc.ai_rank) as rank,
        ra.title,
        pc.title_zh,
        pc.summary,
        pc.summary_zh,
        pc.category,
        s.name as source,
        ra.url,
        ra.published_at,
        pc.created_at,
        char_length(coalesce(nullif(ra.full_content_text, ''), nullif(ra.content_text, ''), '')) as "contentLength",
        ${readMoreAvailabilitySql()} as "hasFullContent"
      from processed_contents pc
      join raw_articles ra on ra.id = pc.raw_article_id
      join sources s on s.id = ra.source_id
      left join content_read_more crm on crm.content_id = pc.id
      where pc.routing = 'long_form'
        and coalesce(pc.display_rank, pc.ai_rank) is not null
        and pc.daily_date = $1::date
      order by coalesce(pc.display_rank, pc.ai_rank) asc, pc.created_at asc, pc.id asc
      limit ${LONG_FORM_DISPLAY_CUTOFF}
    `,
    [range.date],
  );

  return result.rows.map(toBriefContentItem);
}

async function loadInspirationItems(
  pool: DailyBriefQueryable,
  range: ShanghaiDayRange,
): Promise<BriefInspirationItem[]> {
  const result = await pool.query<InspirationRow>(
    `
      select
        pc.id,
        ra.title,
        pc.title_zh,
        pc.summary,
        pc.summary_zh,
        s.name as source,
        ra.url,
        ra.image_url,
        case when s.name='xkcd' then ra.metadata->'xkcd' else null end as xkcd_metadata,
        ra.published_at,
        pc.created_at
      from processed_contents pc
      join raw_articles ra on ra.id = pc.raw_article_id
      join sources s on s.id = ra.source_id
      where pc.routing = 'inspiration'
        and pc.daily_date = $1::date
      order by pc.created_at asc, pc.id asc
    `,
    [range.date],
  );

  return result.rows.map((row) => {
    const xkcd = row.xkcd_metadata;
    const enrichment =
      xkcd?.enrichment && typeof xkcd.enrichment === 'object'
        ? (xkcd.enrichment as Record<string, unknown>)
        : null;
    return {
      id: row.id,
      title: row.title,
      title_zh: row.title_zh,
      summary: row.summary,
      summary_zh: row.summary_zh,
      source: row.source,
      url: row.url,
      image_url: row.image_url,
      published_at: toIsoString(row.published_at),
      created_at: toIsoString(row.created_at) ?? '',
      ...(row.source === 'xkcd'
        ? {
            title_text: typeof xkcd?.title_text === 'string' ? xkcd.title_text : null,
            title_text_zh:
              typeof enrichment?.title_text_zh === 'string' ? enrichment.title_text_zh : null,
            explain_xkcd_url:
              typeof enrichment?.reference_url === 'string' ? enrichment.reference_url : null,
            explain_xkcd_license:
              typeof enrichment?.reference_license === 'string'
                ? enrichment.reference_license
                : null,
          }
        : {}),
    };
  });
}

function createEmptyDigests(): Record<string, BriefDigestItem[]> {
  return Object.fromEntries(DIGEST_CATEGORY_KEYS.map((category) => [category, []]));
}

function toBriefContentItem(row: ContentRow): BriefContentItem {
  return {
    id: row.id,
    rank: row.rank,
    title: row.title,
    title_zh: row.title_zh,
    summary: row.summary,
    summary_zh: row.summary_zh,
    source: row.source,
    url: row.url,
    published_at: toIsoString(row.published_at),
    created_at: toIsoString(row.created_at) ?? '',
    // Legacy API name: this is Read More eligibility, including allowlisted on-demand fetching.
    has_full_content: row.hasFullContent,
    contentLength: row.contentLength,
  };
}

function countDigestsByCategory(
  digests: Record<string, BriefContentItem[]>,
): Record<string, number> {
  return Object.fromEntries(
    Object.entries(digests).map(([category, items]) => [category, items.length]),
  );
}

function toIsoString(value: Date | string | null): string | null {
  if (value === null) {
    return null;
  }

  if (value instanceof Date) {
    return value.toISOString();
  }

  return new Date(value).toISOString();
}

/** Only absolute HTTP(S) image URLs are exposed to the public Digest. */
function normalizeDigestImageUrl(value: string | null | undefined): string | null {
  if (!value?.trim()) return null;
  try {
    const url = new URL(value.trim());
    if (
      !['http:', 'https:'].includes(url.protocol) ||
      !url.hostname ||
      url.username ||
      url.password
    )
      return null;
    return url.href;
  } catch {
    return null;
  }
}
