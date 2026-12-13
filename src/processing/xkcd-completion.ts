import type { Pool } from 'pg';
import { JSDOM } from 'jsdom';
import { fetchXkcdComic, xkcdComicNumber, type XkcdSourceMetadata } from './xkcd-source.js';

export type XkcdCompletionSummary = {
  attempted: number;
  updated: number;
  failed: number;
  skipped: number;
};

export async function completeXkcdSource(
  pool: Pick<Pool, 'query'>,
  scope: { startAt: string; endAt: string },
  request: typeof fetch = fetch,
  sourceNames: string[] = [],
): Promise<XkcdCompletionSummary> {
  if (sourceNames.length && !sourceNames.includes('xkcd'))
    return { attempted: 0, updated: 0, failed: 0, skipped: 0 };
  const rows = await pool.query<{
    id: string;
    url: string | null;
    content_text: string | null;
    metadata: Record<string, unknown> | null;
  }>(
    `select ra.id, ra.url, ra.content_text, ra.metadata
     from raw_articles ra join sources s on s.id=ra.source_id
     where s.name='xkcd' and ra.published_at >= $1::timestamptz
       and ra.published_at < $2::timestamptz
     order by ra.published_at, ra.id`,
    [scope.startAt, scope.endAt],
  );
  const summary = { attempted: 0, updated: 0, failed: 0, skipped: 0 };
  for (const row of rows.rows) {
    const num = xkcdComicNumber(row.url);
    const existing = row.metadata?.xkcd as Partial<XkcdSourceMetadata> | undefined;
    if (!num || (existing?.num === num && existing.title_text)) {
      summary.skipped++;
      continue;
    }
    summary.attempted++;
    try {
      const comic = await fetchXkcdComic(num, request);
      const updated = await pool.query(
        `update raw_articles
         set image_url=$2, title=$3,
             metadata=jsonb_set(coalesce(metadata, '{}'::jsonb), '{xkcd}',
               coalesce(metadata->'xkcd', '{}'::jsonb) || $4::jsonb, true)
         where id=$1::uuid`,
        [row.id, comic.imageUrl, comic.title, JSON.stringify(comic.metadata)],
      );
      if (updated.rowCount !== 1) throw new Error('Raw article update did not affect one row');
      summary.updated++;
    } catch (error) {
      summary.failed++;
      console.error(`[xkcd completion] ${row.id}:`, error);
      // RSS content and image remain intact. Existing HTML can still supply Title Text.
      const titleText = existingHtmlTitleText(row.content_text);
      if (titleText) {
        try {
          await pool.query(
            `update raw_articles set metadata=jsonb_set(coalesce(metadata, '{}'::jsonb), '{xkcd}',
               coalesce(metadata->'xkcd', '{}'::jsonb) || $2::jsonb, true) where id=$1::uuid`,
            [
              row.id,
              JSON.stringify({
                num,
                title_text: titleText,
                transcript: null,
                published_date: null,
              }),
            ],
          );
        } catch (fallbackError) {
          console.error(`[xkcd completion] HTML fallback ${row.id}:`, fallbackError);
        }
      }
    }
  }
  return summary;
}

export function existingHtmlTitleText(content: string | null): string | null {
  if (!content?.includes('<img')) return null;
  const document = new JSDOM(content).window.document;
  const title = document.querySelector('img[title]')?.getAttribute('title')?.trim();
  return title || null;
}
