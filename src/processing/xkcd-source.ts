import { z } from 'zod';

const ComicSchema = z.object({
  num: z.number().int().positive(),
  title: z.string(),
  img: z.url(),
  alt: z.string(),
  transcript: z.string().nullish(),
  year: z.string(),
  month: z.string(),
  day: z.string(),
});

export type XkcdSourceMetadata = {
  num: number;
  title_text: string;
  transcript: string | null;
  published_date: string;
};

export function xkcdComicNumber(value: string | null): number | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (!['xkcd.com', 'www.xkcd.com'].includes(url.hostname.toLowerCase())) return null;
    const match = /^\/(\d+)\/?$/.exec(url.pathname);
    const num = Number(match?.[1]);
    return Number.isSafeInteger(num) && num > 0 ? num : null;
  } catch {
    return null;
  }
}

export function httpImageUrl(value: string): string | null {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
  } catch {
    return null;
  }
}

export async function fetchXkcdComic(
  num: number,
  request: typeof fetch = fetch,
): Promise<{ title: string; imageUrl: string; metadata: XkcdSourceMetadata }> {
  const response = await request(`https://xkcd.com/${num}/info.0.json`, {
    signal: AbortSignal.timeout(10_000),
    headers: { Accept: 'application/json' },
  });
  if (!response.ok) throw new Error(`xkcd JSON returned ${response.status}`);
  const comic = ComicSchema.parse(await response.json());
  if (comic.num !== num) throw new Error('xkcd JSON comic number mismatch');
  const imageUrl = httpImageUrl(comic.img);
  if (!imageUrl) throw new Error('xkcd JSON image URL is invalid');
  const date = `${comic.year}-${comic.month.padStart(2, '0')}-${comic.day.padStart(2, '0')}`;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date)))
    throw new Error('xkcd JSON date is invalid');
  return {
    imageUrl,
    title: comic.title,
    metadata: {
      num,
      title_text: comic.alt,
      transcript: comic.transcript?.trim() || null,
      published_date: date,
    },
  };
}
