import { z } from 'zod';
import { isSafeLibraryLink, validateLibraryRichText } from './library-format.js';

export class LibraryInputError extends Error {
  readonly status = 400;
  constructor(
    message: string,
    readonly issues?: string[],
  ) {
    super(message);
  }
}

export class LibraryConfigurationError extends Error {
  readonly status = 503;
}

export type LibraryListQuery = {
  type?: string;
  platform?: string;
  tag?: string;
  featured?: boolean;
  homepage?: boolean;
  q?: string;
};

export function parseLibraryQuery(url: string, admin = false): LibraryListQuery {
  const params = new URL(url).searchParams;
  const allowed = admin
    ? new Set(['q'])
    : new Set(['type', 'platform', 'tag', 'featured', 'homepage', 'q']);
  for (const key of params.keys()) {
    if (!allowed.has(key) || params.getAll(key).length !== 1) {
      throw new LibraryInputError(`Invalid query parameter: ${key}.`);
    }
  }
  const featured = params.get('featured');
  if (featured !== null && featured !== '0' && featured !== '1') {
    throw new LibraryInputError('Invalid featured filter.');
  }
  const homepage = params.get('homepage');
  if (homepage !== null && homepage !== 'true' && homepage !== 'false') {
    throw new LibraryInputError('Invalid homepage filter.');
  }
  const q = params.get('q') ?? undefined;
  return {
    type: params.get('type') || undefined,
    platform: params.get('platform') || undefined,
    tag: params.get('tag') || undefined,
    featured: featured === null ? undefined : featured === '1',
    homepage: homepage === null ? undefined : homepage === 'true',
    q: q?.trim() ? q : undefined,
  };
}

export function parseLibraryId(raw: string): number {
  if (!raw || [...raw].some((char) => char < '0' || char > '9') || raw[0] === '0') {
    throw new LibraryInputError('Invalid content ID.');
  }
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > 2147483647) {
    throw new LibraryInputError('Invalid content ID.');
  }
  return value;
}

const limited = (max: number) => z.string().refine((value) => [...value].length <= max);
const textBytes = z.string().refine((value) => Buffer.byteLength(value, 'utf8') <= 65535);
const scoreKeys = {
  difficulty: z.number().nullable().optional(),
  originality: z.number().nullable().optional(),
  depth: z.number().nullable().optional(),
  production_cost: z.number().nullable().optional(),
  expertise_required: z.number().nullable().optional(),
};
const labelKeys = {
  difficulty: z.string().nullable().optional(),
  originality: z.string().nullable().optional(),
  depth: z.string().nullable().optional(),
  production_cost: z.string().nullable().optional(),
  expertise_required: z.string().nullable().optional(),
};
const array = (max: number) =>
  z.array(limited(max)).refine((values) => new Set(values).size === values.length);

function validDate(value: string): boolean {
  if (value.length !== 10 || value[4] !== '-' || value[7] !== '-') return false;
  const digits = [0, 1, 2, 3, 5, 6, 8, 9];
  if (digits.some((index) => value[index] < '0' || value[index] > '9')) return false;
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8, 10));
  if (year < 1 || month < 1 || month > 12) return false;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day >= 1 && day <= days[month - 1];
}

export function isValidLibraryAssetPath(value: string): boolean {
  if (
    !value.startsWith('/') ||
    value.startsWith('//') ||
    value.includes('\\') ||
    value.includes('?') ||
    value.includes('#') ||
    [...value].some((char) => char.codePointAt(0)! < 32 || char.codePointAt(0) === 127)
  ) {
    return false;
  }
  const segments = value.slice(1).split('/');
  if (segments.some((part) => !part)) return false;
  for (const segment of segments) {
    let decoded = segment;
    for (let i = 0; i < 4; i++) {
      let next: string;
      try {
        next = decodeURIComponent(decoded);
      } catch {
        return false;
      }
      if (
        next === '.' ||
        next === '..' ||
        next.includes('/') ||
        next.includes('\\') ||
        next.includes('?') ||
        next.includes('#') ||
        [...next].some((char) => char.codePointAt(0)! < 32 || char.codePointAt(0) === 127)
      )
        return false;
      if (next === decoded) break;
      decoded = next;
    }
  }
  return true;
}

export function libraryAssetBaseUrl(): string {
  const raw = process.env.LIBRARY_ASSET_BASE_URL;
  if (!raw) throw new LibraryConfigurationError('Library asset base URL is not configured.');
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new LibraryConfigurationError('Library asset base URL is invalid.');
  }
  const authorityStart = raw.indexOf('://') + 3;
  const pathStart = raw.indexOf('/', authorityStart);
  const rawPath = pathStart < 0 ? '' : raw.slice(pathStart);
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    !url.hostname ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    (rawPath !== '' && rawPath !== '/') ||
    raw.includes('?') ||
    raw.includes('#') ||
    raw.startsWith('//') ||
    (process.env.NODE_ENV === 'production' && url.protocol !== 'https:')
  ) {
    throw new LibraryConfigurationError('Library asset base URL is invalid.');
  }
  return url.origin;
}

export function libraryAssetUrl(base: string, path: string): string {
  if (!isValidLibraryAssetPath(path)) throw new Error('Invalid Library asset path in database.');
  const segments = path
    .slice(1)
    .split('/')
    .map((segment) => {
      let decoded = segment;
      for (let i = 0; i < 4; i++) {
        const next = decodeURIComponent(decoded);
        if (next === decoded) break;
        decoded = next;
      }
      return encodeURIComponent(decoded);
    });
  return `${base}/${segments.join('/')}`;
}

export const defaultLibraryIconPath: Record<string, string> = {
  视频: '/icons/notion/movie-clapboard-play_yellow.svg',
  书籍: '/icons/notion/book-closed_brown.svg',
  纪录片: '/icons/notion/video-camera_blue.svg',
  网站: '/icons/notion/globe_blue.svg',
  文章: '/icons/notion/pen_red.svg',
  播客: '/icons/notion/bookmark_gray.svg',
};
export function libraryIconPath(type: string, explicit: string | null): string {
  return explicit ?? defaultLibraryIconPath[type] ?? defaultLibraryIconPath['网站'];
}

const WriteSchema = z.strictObject({
  title: limited(500).refine((value) => value.trim().length > 0),
  type: limited(50),
  platform: limited(100),
  author: limited(200).nullable(),
  link: textBytes.nullable(),
  homepage: limited(500).nullable(),
  summary: textBytes,
  why_recommend: textBytes,
  why_recommend_format: z.enum(['legacy_html', 'markdown_html']),
  time_cost: limited(50).nullable(),
  classic: z.boolean(),
  score: z.strictObject(scoreKeys),
  score_labels: z.strictObject(labelKeys),
  added_at: z.string().refine(validDate),
  tags: array(50),
  languages: array(10),
  audiences: array(200),
  cover_path: z.string().refine(isValidLibraryAssetPath).nullable(),
  icon_path: z.string().refine(isValidLibraryAssetPath).nullable(),
  featured_order: z.number().int().min(1).max(2147483647).nullable(),
});

export type LibraryWriteInput = z.infer<typeof WriteSchema>;

export function parseLibraryWriteInput(
  value: unknown,
  previous?: { why_recommend: string; why_recommend_format: string },
): LibraryWriteInput {
  const parsed = WriteSchema.safeParse(value);
  if (!parsed.success) {
    throw new LibraryInputError(
      'Invalid Library content.',
      parsed.error.issues.map((issue) => `${issue.path.join('.') || 'body'}: ${issue.message}`),
    );
  }
  const item = parsed.data;
  if (
    !previous ||
    previous.why_recommend !== item.why_recommend ||
    previous.why_recommend_format !== item.why_recommend_format
  ) {
    const issues = validateLibraryRichText(item.why_recommend, item.why_recommend_format);
    if (issues.length) throw new LibraryInputError('Invalid why_recommend.', issues);
  }
  // Link fields are preserved verbatim. Rendering must separately call isSafeLibraryLink.
  return item;
}

export { isSafeLibraryLink };
