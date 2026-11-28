import type { Pool, PoolClient } from 'pg';
import {
  libraryAssetBaseUrl,
  libraryAssetUrl,
  libraryIconPath,
  type LibraryListQuery,
  type LibraryWriteInput,
} from './library-contracts.js';

type Client = Pool | PoolClient;
export type LibraryRow = {
  id: number;
  title: string;
  type: string;
  platform: string;
  author: string | null;
  link: string | null;
  homepage: string | null;
  summary: string;
  why_recommend: string;
  why_recommend_format: 'legacy_html' | 'markdown_html';
  time_cost: string | null;
  classic: boolean;
  score: LibraryWriteInput['score'];
  score_labels: LibraryWriteInput['score_labels'];
  added_at: string;
  tags: string[];
  languages: string[];
  audiences: string[];
  cover_path: string | null;
  icon_path: string | null;
  featured_order: number | null;
  created_at: Date;
  updated_at: Date;
};

export type LibraryPublicRow = Omit<LibraryRow, 'created_at' | 'updated_at'>;

const publicColumns = `id,title,type,platform,author,link,homepage,summary,why_recommend,
  why_recommend_format,time_cost,classic,score,score_labels,added_at::text AS added_at,
  tags,languages,audiences,cover_path,icon_path,featured_order`;
const columns = `${publicColumns},created_at,updated_at`;

export async function libraryPublicRows(db: Client): Promise<LibraryPublicRow[]> {
  const result = await db.query(`SELECT ${publicColumns} FROM contents`);
  return result.rows as LibraryPublicRow[];
}

export async function libraryRows(db: Client): Promise<LibraryRow[]> {
  const result = await db.query(`SELECT ${columns} FROM contents`);
  return result.rows as LibraryRow[];
}

export async function libraryRow(db: Client, id: number): Promise<LibraryRow | null> {
  const result = await db.query(`SELECT ${columns} FROM contents WHERE id=$1`, [id]);
  return (result.rows[0] as LibraryRow | undefined) ?? null;
}

export async function libraryPublicRow(db: Client, id: number): Promise<LibraryPublicRow | null> {
  const result = await db.query(`SELECT ${publicColumns} FROM contents WHERE id=$1`, [id]);
  return (result.rows[0] as LibraryPublicRow | undefined) ?? null;
}

export async function lockLibraryContent(
  db: PoolClient,
  id: number,
): Promise<Pick<LibraryRow, 'why_recommend' | 'why_recommend_format'> | null> {
  const result = await db.query(
    'SELECT why_recommend,why_recommend_format FROM contents WHERE id=$1 FOR UPDATE',
    [id],
  );
  return result.rows[0] ?? null;
}

function matches(item: LibraryPublicRow, query: LibraryListQuery, admin: boolean): boolean {
  if (!admin) {
    if (query.type && item.type !== query.type) return false;
    if (query.platform && item.platform !== query.platform) return false;
    if (query.tag && !item.tags.includes(query.tag)) return false;
    if (query.featured && !item.classic) return false;
    if (query.homepage !== undefined && (item.featured_order !== null) !== query.homepage)
      return false;
  }
  if (query.q) {
    const needle = query.q.toLowerCase();
    const values = admin
      ? [item.title, item.author, item.platform, item.summary]
      : [item.title, item.summary, item.author, item.why_recommend, ...item.tags];
    if (!values.some((value) => value?.toLowerCase().includes(needle))) return false;
  }
  return true;
}

export function selectLibraryRows<T extends LibraryPublicRow>(
  rows: T[],
  query: LibraryListQuery,
  admin = false,
): T[] {
  return rows
    .filter((item) => matches(item, query, admin))
    .sort((a, b) => {
      if (!admin && query.homepage === true) {
        return a.featured_order! - b.featured_order! || a.id - b.id;
      }
      return b.added_at.localeCompare(a.added_at) || b.id - a.id;
    });
}

export function toAdminLibraryItem(row: LibraryRow, base: string | null = libraryAssetBaseUrl()) {
  return {
    ...row,
    cover: base && row.cover_path !== null ? libraryAssetUrl(base, row.cover_path) : null,
    icon: base ? libraryAssetUrl(base, libraryIconPath(row.type, row.icon_path)) : '',
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

export function toPublicLibraryItem(row: LibraryPublicRow, base = libraryAssetBaseUrl()) {
  return {
    id: row.id,
    title: row.title,
    type: row.type,
    platform: row.platform,
    author: row.author,
    link: row.link,
    homepage: row.homepage === '' ? null : row.homepage,
    summary: row.summary,
    why_recommend: row.why_recommend,
    why_recommend_format: row.why_recommend_format,
    time_cost: row.time_cost,
    classic: row.classic,
    added_at: row.added_at,
    tags: [...new Set(row.tags)].sort(),
    languages: [...new Set(row.languages)].sort(),
    audiences: row.audiences,
    score: row.score,
    score_labels: row.score_labels,
    cover: row.cover_path === null ? null : libraryAssetUrl(base, row.cover_path),
    icon: libraryAssetUrl(base, libraryIconPath(row.type, row.icon_path)),
    featured_order: row.featured_order,
  };
}

function writeValues(item: LibraryWriteInput): unknown[] {
  return [
    item.title,
    item.type,
    item.platform,
    item.author,
    item.link,
    item.homepage,
    item.summary,
    item.why_recommend,
    item.why_recommend_format,
    item.time_cost,
    item.classic,
    JSON.stringify(item.score),
    JSON.stringify(item.score_labels),
    item.added_at,
    item.tags,
    item.languages,
    item.audiences,
    item.cover_path,
    item.icon_path,
    item.featured_order,
  ];
}

export async function createLibraryContent(
  db: Client,
  item: LibraryWriteInput,
): Promise<LibraryRow> {
  const result = await db.query(
    `INSERT INTO contents
    (title,type,platform,author,link,homepage,summary,why_recommend,why_recommend_format,
    time_cost,classic,score,score_labels,added_at,tags,languages,audiences,cover_path,icon_path,featured_order)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13::jsonb,$14,
      $15::text[],$16::text[],$17::text[],$18,$19,$20) RETURNING ${columns}`,
    writeValues(item),
  );
  return result.rows[0] as LibraryRow;
}

export async function updateLibraryContent(
  db: PoolClient,
  id: number,
  item: LibraryWriteInput,
): Promise<LibraryRow | null> {
  const result = await db.query(
    `UPDATE contents SET
    title=$2,type=$3,platform=$4,author=$5,link=$6,homepage=$7,summary=$8,
    why_recommend=$9,why_recommend_format=$10,time_cost=$11,classic=$12,
    score=$13::jsonb,score_labels=$14::jsonb,added_at=$15,tags=$16::text[],
    languages=$17::text[],audiences=$18::text[],cover_path=$19,icon_path=$20,
    featured_order=$21 WHERE id=$1 RETURNING ${columns}`,
    [id, ...writeValues(item)],
  );
  return (result.rows[0] as LibraryRow | undefined) ?? null;
}

export async function deleteLibraryContent(db: Client, id: number): Promise<boolean> {
  const result = await db.query('DELETE FROM contents WHERE id=$1 RETURNING id', [id]);
  return Boolean(result.rowCount);
}
