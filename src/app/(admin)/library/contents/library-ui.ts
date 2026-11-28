import type { LibraryWriteInput } from '@/lib/library-contracts.js';

export type AdminLibraryItem = LibraryWriteInput & {
  id: number;
  cover: string | null;
  icon: string;
  created_at: string;
  updated_at: string;
};

export const knownTypes = ['文章', '书籍', '视频', '播客', '网站', '纪录片'];
export const knownPlatforms = [
  'Website',
  'Book',
  'YouTube',
  'BiliBili',
  'Blog',
  'Podcast',
  'Wechat',
  'TED',
];

export const scoreOptions = {
  difficulty: [
    [1, '入门'],
    [2, '初级'],
    [3, '中级'],
    [4, '高级'],
  ],
  originality: [
    [2, '部分原创'],
    [3, '较为原创'],
    [4, '高度原创'],
    [5, '完全原创'],
  ],
  depth: [
    [1, '浅层'],
    [2, '基础'],
    [3, '中等'],
    [4, '深入'],
    [5, '透彻'],
  ],
  production_cost: [
    [2, '低成本'],
    [3, '中等成本'],
    [4, '高成本'],
    [5, '极高成本'],
  ],
  expertise_required: [
    [2, '初级'],
    [3, '中级'],
    [4, '高级'],
    [5, '专家'],
  ],
} as const;

export const scoreNames = {
  difficulty: '难度',
  originality: '原创性',
  depth: '深度',
  production_cost: '制作成本',
  expertise_required: '专业度',
} as const;

export type ScoreKey = keyof typeof scoreOptions;

export function libraryToday(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

export function newLibraryDraft(date = libraryToday()): LibraryWriteInput {
  return {
    title: '',
    type: '文章',
    platform: 'Website',
    author: '',
    link: '',
    homepage: '',
    summary: '',
    why_recommend: '',
    why_recommend_format: 'markdown_html',
    time_cost: '',
    classic: false,
    score: { difficulty: 1, originality: 3, depth: 3, production_cost: 2, expertise_required: 2 },
    score_labels: {
      difficulty: '入门',
      originality: '较为原创',
      depth: '中等',
      production_cost: '低成本',
      expertise_required: '初级',
    },
    added_at: date,
    tags: [],
    languages: ['zh'],
    audiences: [],
    cover_path: null,
    icon_path: null,
    featured_order: null,
  };
}

export function writeDraft(item: AdminLibraryItem): LibraryWriteInput {
  return {
    title: item.title,
    type: item.type,
    platform: item.platform,
    author: item.author,
    link: item.link,
    homepage: item.homepage,
    summary: item.summary,
    why_recommend: item.why_recommend,
    why_recommend_format: item.why_recommend_format,
    time_cost: item.time_cost,
    classic: item.classic,
    score: { ...item.score },
    score_labels: { ...item.score_labels },
    added_at: item.added_at,
    tags: [...item.tags],
    languages: [...item.languages],
    audiences: [...item.audiences],
    cover_path: item.cover_path,
    icon_path: item.icon_path,
    featured_order: item.featured_order,
  };
}

// One visual line per audience. Escapes make historical line breaks reversible.
export function audienceLines(values: string[]): string {
  return values
    .map((value) => value.replaceAll('\\', '\\\\').replaceAll('\r', '\\r').replaceAll('\n', '\\n'))
    .join('\n');
}

export function parseAudienceLines(text: string): string[] {
  if (text === '') return [];
  return text
    .split('\n')
    .map((line) =>
      line.replace(/\\(\\|r|n)/g, (_, escaped: string) =>
        escaped === 'n' ? '\n' : escaped === 'r' ? '\r' : '\\',
      ),
    );
}

export function filterLibraryItems(
  items: AdminLibraryItem[],
  search: string,
  type: string,
  platform: string,
): AdminLibraryItem[] {
  const needle = search.toLocaleLowerCase();
  return items.filter(
    (item) =>
      (!needle || item.title.toLocaleLowerCase().includes(needle)) &&
      (!type || item.type === type) &&
      (!platform || item.platform === platform),
  );
}

export function libraryAdminApiBase(pathname: string): string {
  const marker = '/library/contents';
  const index = pathname.indexOf(marker);
  if (index < 0) throw new Error('Library route is unavailable.');
  return `${pathname.slice(0, index)}/api/admin/library/contents`;
}

export function libraryAssetApiBase(pathname: string): string {
  return `${libraryAdminApiBase(pathname).slice(0, -'contents'.length)}assets`;
}

export async function libraryResponse<T>(response: Response): Promise<T> {
  const body: unknown = await response.json();
  if (!response.ok) {
    const error = body as { error?: string; issues?: string[] };
    throw new Error(
      [error.error ?? `请求失败 (${response.status})`, ...(error.issues ?? [])].join(' · '),
    );
  }
  return body as T;
}
