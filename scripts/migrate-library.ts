import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import mysql, { type Connection, type RowDataPacket } from 'mysql2/promise';
import { parse } from 'dotenv';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import type { Pool, PoolClient } from 'pg';
import { libraryResourceMap } from './library-resource-map.js';
import { createSourceRestoreSql } from './library-source-backup.js';

type SourceContent = {
  id: number;
  title: string;
  type: string;
  platform: string;
  author: string | null;
  link: string | null;
  homepage: string | null;
  summary: string;
  why_recommend: string;
  time_cost: string | null;
  classic: number;
  score_json: string;
  score_labels_json: string;
  added_at: string;
};
type Relation = { content_id: number; value: string };
type SourceSnapshot = {
  capturedAt: string;
  database: string;
  ddl: Record<string, string>;
  contents: SourceContent[];
  tags: Relation[];
  languages: Relation[];
  audiences: Relation[];
};
type TargetContent = {
  id: number;
  title: string;
  type: string;
  platform: string;
  author: string | null;
  link: string | null;
  homepage: string | null;
  summary: string;
  why_recommend: string;
  why_recommend_format: 'legacy_html';
  time_cost: string | null;
  classic: boolean;
  score: Record<string, unknown>;
  score_labels: Record<string, unknown>;
  added_at: string;
  tags: string[];
  languages: string[];
  audiences: string[];
  cover_path: string | null;
  icon_path: string | null;
  featured_order: number | null;
};

const args = process.argv.slice(2);
const execute = args.includes('--execute');
if (
  args.some(
    (arg) =>
      !['--execute', '--dry-run'].includes(arg) &&
      !arg.startsWith('--plan=') &&
      !arg.startsWith('--mysql-env='),
  )
) {
  throw new Error('Use --dry-run or --execute --plan=<dry-run plan path> [--mysql-env=<path>].');
}
if (execute && args.includes('--dry-run')) throw new Error('Choose one mode.');
const planPath = args.find((arg) => arg.startsWith('--plan='))?.slice('--plan='.length);
if (execute && !planPath) throw new Error('--execute requires --plan=<dry-run plan path>.');
const mysqlEnvPath =
  args.find((arg) => arg.startsWith('--mysql-env='))?.slice('--mysql-env='.length) ??
  '../Xfield/apps/api/.env';

for (const file of ['.env.local', '.env']) {
  try {
    const values = parse(await readFile(file));
    for (const key of ['LIBRARY_DATABASE_URL', 'LIBRARY_DATABASE_SSL', 'DATABASE_URL']) {
      if (process.env[key] === undefined && values[key] !== undefined)
        process.env[key] = values[key];
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}
const mysqlConfig = parse(await readFile(mysqlEnvPath));
for (const key of ['MYSQL_HOST', 'MYSQL_USER', 'MYSQL_PASSWORD', 'MYSQL_DATABASE']) {
  if (!mysqlConfig[key]) throw new Error(`Missing ${key} in MySQL source configuration.`);
}
if (
  execute &&
  mysqlConfig.MYSQL_SSL !== '1' &&
  !['127.0.0.1', 'localhost', '::1'].includes(mysqlConfig.MYSQL_HOST)
) {
  throw new Error('Formal import requires a TLS-protected MySQL connection or a local SSH tunnel.');
}
const libraryUrl = new URL(process.env.LIBRARY_DATABASE_URL ?? '');
const aiUrl = new URL(process.env.DATABASE_URL ?? '');
if (`${libraryUrl.host}/${libraryUrl.username}` === `${aiUrl.host}/${aiUrl.username}`) {
  throw new Error('Library and AI connection targets are identical.');
}

const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const runDir = path.resolve(
  'runtime/library-migration',
  new Date().toISOString().replace(/[:.]/g, '-'),
);
await mkdir(runDir, { recursive: true, mode: 0o700 });

async function savePrivate(name: string, value: unknown) {
  await writeFile(path.join(runDir, name), `${JSON.stringify(value, null, 2)}\n`, {
    flag: 'wx',
    mode: 0o600,
  });
}

async function readSource(connection: Connection): Promise<SourceSnapshot> {
  await connection.query('START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY');
  try {
    const [identity] = await connection.query<RowDataPacket[]>('SELECT DATABASE() AS db');
    const database = String(identity[0]?.db ?? '');
    if (database !== mysqlConfig.MYSQL_DATABASE)
      throw new Error('MySQL database identity changed.');
    const ddl: Record<string, string> = {};
    for (const table of ['contents', 'content_tags', 'content_languages', 'content_audiences']) {
      const [rows] = await connection.query<RowDataPacket[]>(`SHOW CREATE TABLE \`${table}\``);
      ddl[table] = String(rows[0]?.['Create Table'] ?? '');
      if (!ddl[table]) throw new Error(`Missing source DDL for ${table}.`);
    }
    const [contents] = await connection.query<
      RowDataPacket[]
    >(`SELECT id,title,type,platform,author,link,
      homepage,summary,why_recommend,time_cost,classic,CAST(score AS CHAR) AS score_json,
      CAST(score_labels AS CHAR) AS score_labels_json,CAST(added_at AS CHAR) AS added_at
      FROM contents ORDER BY id`);
    const relations = async (table: string, column: string): Promise<Relation[]> => {
      const [rows] = await connection.query<RowDataPacket[]>(
        `SELECT content_id,\`${column}\` AS value FROM \`${table}\` ORDER BY content_id,\`${column}\` COLLATE utf8mb4_bin`,
      );
      return rows as Relation[];
    };
    return {
      capturedAt: new Date().toISOString(),
      database,
      ddl,
      contents: contents as SourceContent[],
      tags: await relations('content_tags', 'tag'),
      languages: await relations('content_languages', 'language'),
      audiences: await relations('content_audiences', 'audience'),
    };
  } finally {
    await connection.query('ROLLBACK');
  }
}

const scoreKeys = new Set([
  'difficulty',
  'originality',
  'depth',
  'production_cost',
  'expertise_required',
]);
const legacyFields = [
  'id',
  'title',
  'type',
  'platform',
  'author',
  'link',
  'homepage',
  'summary',
  'why_recommend',
  'time_cost',
  'added_at',
] as const;

function transform(source: SourceSnapshot) {
  const issues: string[] = [];
  const ids = new Set(source.contents.map((item) => item.id));
  if (ids.size !== source.contents.length) issues.push('Duplicate source content IDs.');
  if (
    Object.keys(libraryResourceMap).length !== ids.size ||
    [...ids].some((id) => !(id in libraryResourceMap))
  ) {
    issues.push('Resource map does not exactly cover source IDs.');
  }
  const group = (rows: Relation[], label: string, maxChars: number) => {
    const byId = new Map<number, string[]>();
    for (const row of rows) {
      if (!ids.has(row.content_id)) issues.push(`${label}: orphan content ${row.content_id}.`);
      if (typeof row.value !== 'string' || [...row.value].length > maxChars) {
        issues.push(`${label}: invalid element on content ${row.content_id}.`);
      }
      const values = byId.get(row.content_id) ?? [];
      if (values.includes(row.value))
        issues.push(`${label}: duplicate on content ${row.content_id}.`);
      values.push(row.value);
      byId.set(row.content_id, values);
    }
    return byId;
  };
  const tags = group(source.tags, 'tags', 50);
  const languages = group(source.languages, 'languages', 10);
  const audiences = group(source.audiences, 'audiences', 200);
  const rowChecks: Array<Record<string, unknown>> = [];
  const items: TargetContent[] = source.contents.map((old) => {
    let score: Record<string, unknown> = {};
    let labels: Record<string, unknown> = {};
    try {
      score = JSON.parse(old.score_json) as Record<string, unknown>;
      labels = JSON.parse(old.score_labels_json) as Record<string, unknown>;
      for (const [name, object, valueType] of [
        ['score', score, 'number'],
        ['score_labels', labels, 'string'],
      ] as const) {
        if (!object || typeof object !== 'object' || Array.isArray(object)) throw new Error(name);
        for (const [key, value] of Object.entries(object)) {
          if (!scoreKeys.has(key) || (value !== null && typeof value !== valueType)) {
            issues.push(`ID ${old.id}: invalid ${name}.${key}.`);
          }
        }
      }
    } catch {
      issues.push(`ID ${old.id}: invalid score JSON.`);
    }
    for (const [field, max] of [
      ['title', 500],
      ['type', 50],
      ['platform', 100],
      ['author', 200],
      ['homepage', 500],
      ['time_cost', 50],
    ] as const) {
      const value = old[field];
      if (value !== null && (typeof value !== 'string' || [...value].length > max)) {
        issues.push(`ID ${old.id}: ${field} exceeds its target type.`);
      }
    }
    for (const field of ['link', 'summary', 'why_recommend'] as const) {
      const value = old[field];
      if (
        value !== null &&
        (typeof value !== 'string' || Buffer.byteLength(value, 'utf8') > 65535)
      ) {
        issues.push(`ID ${old.id}: ${field} exceeds TEXT byte limit.`);
      }
    }
    if (!Number.isInteger(old.id) || old.id <= 0 || old.id > 2147483647)
      issues.push(`Invalid source ID ${old.id}.`);
    if (![0, 1].includes(old.classic)) issues.push(`ID ${old.id}: invalid classic.`);
    const date = /^\d{4}-\d{2}-\d{2}$/.test(old.added_at)
      ? new Date(`${old.added_at}T00:00:00Z`)
      : null;
    if (!date || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== old.added_at) {
      issues.push(`ID ${old.id}: invalid raw DATE.`);
    }
    const resource = libraryResourceMap[old.id];
    const item: TargetContent = {
      id: old.id,
      title: old.title,
      type: old.type,
      platform: old.platform,
      author: old.author,
      link: old.link,
      homepage: old.homepage,
      summary: old.summary,
      why_recommend: old.why_recommend,
      why_recommend_format: 'legacy_html',
      time_cost: old.time_cost,
      classic: old.classic === 1,
      score,
      score_labels: labels,
      added_at: old.added_at,
      tags: tags.get(old.id) ?? [],
      languages: languages.get(old.id) ?? [],
      audiences: audiences.get(old.id) ?? [],
      cover_path: resource?.coverPath ?? null,
      icon_path: resource?.iconPath ?? null,
      featured_order: old.id === 15 ? 1 : old.id === 3 ? 2 : old.id === 2 ? 3 : null,
    };
    const preserved = legacyFields.filter((field) => Object.is(old[field], item[field]));
    if (preserved.length !== legacyFields.length) {
      issues.push(`ID ${old.id}: a legacy field changed during transformation.`);
    }
    rowChecks.push({
      id: old.id,
      preserved,
      transformed: {
        classic: old.classic === Number(item.classic),
        score: isDeepEqual(score, item.score),
        score_labels: isDeepEqual(labels, item.score_labels),
        tags: item.tags.length,
        languages: item.languages.length,
        audiences: item.audiences.length,
        why_recommend_format: item.why_recommend_format,
        cover_path: item.cover_path,
        icon_path: item.icon_path,
        featured_order: item.featured_order,
      },
    });
    return item;
  });
  if (items.length === 0) issues.push('Source contents is empty.');
  return { items, rowChecks, issues };
}

async function checkTarget(pool: Pool): Promise<number> {
  const migrations = readMigrationFiles({ migrationsFolder: 'drizzle-library' });
  const applied = await pool.query(
    'SELECT hash,created_at FROM drizzle.__drizzle_migrations ORDER BY created_at',
  );
  if (
    applied.rowCount !== migrations.length ||
    applied.rows.some(
      (row, i) =>
        row.hash !== migrations[i].hash || Number(row.created_at) !== migrations[i].folderMillis,
    )
  ) {
    throw new Error('Library Migration history does not match local SQL.');
  }
  return Number((await pool.query('SELECT count(*) AS n FROM public.contents')).rows[0].n);
}

const sourceConnection = await mysql.createConnection({
  host: mysqlConfig.MYSQL_HOST,
  port: Number(mysqlConfig.MYSQL_PORT ?? 3306),
  user: mysqlConfig.MYSQL_USER,
  password: mysqlConfig.MYSQL_PASSWORD,
  database: mysqlConfig.MYSQL_DATABASE,
  charset: 'utf8mb4',
  dateStrings: true,
  connectTimeout: 8000,
  ssl: mysqlConfig.MYSQL_SSL === '1' ? { rejectUnauthorized: true } : undefined,
});
const { getLibraryDatabasePool } = await import('../src/db/index.js');
const targetPool = getLibraryDatabasePool();
let targetClient: PoolClient | undefined;
let targetTransaction = false;
try {
  const source = await readSource(sourceConnection);
  const sourceText = JSON.stringify({ ...source, capturedAt: undefined });
  const sourceHash = digest(sourceText);
  await savePrivate('source-raw.json', source);
  await savePrivate('source-sha256.json', {
    backupSha256: digest(`${JSON.stringify(source, null, 2)}\n`),
    sourceHash,
  });
  await writeFile(path.join(runDir, 'source-restore.sql'), createSourceRestoreSql(source), {
    flag: 'wx',
    mode: 0o600,
  });
  const transformed = transform(source);
  const targetCount = await checkTarget(targetPool);
  const report = {
    mode: execute ? 'execute' : 'dry-run',
    sourceHash,
    sourceCounts: {
      contents: source.contents.length,
      tags: source.tags.length,
      languages: source.languages.length,
      audiences: source.audiences.length,
    },
    targetCountBefore: targetCount,
    coverMapped: transformed.items.filter((item) => item.cover_path).length,
    iconMapped: transformed.items.filter((item) => item.icon_path).length,
    featured: transformed.items
      .filter((item) => item.featured_order !== null)
      .map((item) => ({ id: item.id, order: item.featured_order })),
    sourceNullsAndEmptyStrings: Object.fromEntries(
      (['author', 'link', 'homepage', 'time_cost'] as const).map((field) => [
        field,
        {
          null: source.contents.filter((item) => item[field] === null).length,
          empty: source.contents.filter((item) => item[field] === '').length,
        },
      ]),
    ),
    reviewNeeded: {
      unmatchedCoverIds: transformed.items
        .filter((item) => !item.cover_path)
        .map((item) => item.id),
      prefixMatchedCoverIds: [2, 14, 16, 17],
      titleIconMismatchId: 23,
    },
    rows: transformed.rowChecks,
    issues: [
      ...transformed.issues,
      ...(targetCount ? [`Target already contains ${targetCount} rows.`] : []),
    ],
  };
  await savePrivate('report.json', report);
  if (!execute) {
    await savePrivate('plan.json', { sourceHash, items: transformed.items, issues: report.issues });
    console.log(
      JSON.stringify({
        mode: 'dry-run',
        sourceCounts: report.sourceCounts,
        coverMapped: report.coverMapped,
        iconMapped: report.iconMapped,
        issueCount: report.issues.length,
        report: path.join(runDir, 'report.json'),
        plan: path.join(runDir, 'plan.json'),
        backup: path.join(runDir, 'source-raw.json'),
      }),
    );
  } else {
    const approved = JSON.parse(await readFile(planPath!, 'utf8')) as {
      sourceHash: string;
      items: TargetContent[];
      issues: string[];
    };
    if (
      report.issues.length ||
      approved.issues.length ||
      approved.sourceHash !== sourceHash ||
      !isDeepEqual(approved.items, transformed.items)
    ) {
      throw new Error('Approved dry-run plan differs from live source or has unresolved issues.');
    }
    targetClient = await targetPool.connect();
    await targetClient.query('BEGIN');
    targetTransaction = true;
    await targetClient.query('LOCK TABLE public.contents IN SHARE ROW EXCLUSIVE MODE');
    assert.equal(
      Number((await targetClient.query('SELECT count(*) AS n FROM public.contents')).rows[0].n),
      0,
    );
    for (const item of transformed.items) {
      await targetClient.query(
        `INSERT INTO public.contents
        (id,title,type,platform,author,link,homepage,summary,why_recommend,why_recommend_format,
         time_cost,classic,score,score_labels,added_at,tags,languages,audiences,cover_path,icon_path,featured_order)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14::jsonb,$15,$16::text[],$17::text[],$18::text[],$19,$20,$21)`,
        [
          item.id,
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
        ],
      );
    }
    const loaded = await targetClient.query(`SELECT id,title,type,platform,author,link,homepage,
      summary,why_recommend,why_recommend_format,time_cost,classic,score,score_labels,
      added_at::text AS added_at,tags,languages,audiences,cover_path,icon_path,featured_order
      FROM public.contents ORDER BY id`);
    assert.equal(loaded.rowCount, transformed.items.length);
    const comparison = transformed.items.map((item, index) => ({
      id: item.id,
      fields: Object.fromEntries(
        Object.keys(item).map((field) => [
          field,
          isDeepEqual(loaded.rows[index]?.[field], item[field as keyof TargetContent]),
        ]),
      ),
    }));
    await savePrivate('post-insert-comparison.json', comparison);
    if (comparison.some((row) => Object.values(row.fields).some((equal) => !equal))) {
      throw new Error('Post-insert field comparison failed; transaction rolled back.');
    }
    await targetClient.query(`SELECT setval(pg_get_serial_sequence('public.contents','id'),
      (SELECT max(id) FROM public.contents), true)`);
    await targetClient.query('COMMIT');
    targetTransaction = false;
    const committed = await targetPool.query(`SELECT count(*)::int AS rows,
      min(id) AS min_id,max(id) AS max_id FROM public.contents`);
    const sequence = await targetPool.query(
      'SELECT last_value,is_called FROM public.contents_id_seq',
    );
    const matchesPlan =
      committed.rows[0].rows === transformed.items.length &&
      Number(sequence.rows[0].last_value) === Math.max(...transformed.items.map((item) => item.id));
    await savePrivate('commit-verification.json', {
      ...committed.rows[0],
      sequence: sequence.rows[0],
      matchesPlan,
    });
    if (!matchesPlan)
      throw new Error('Committed row count or identity sequence differs from plan.');
    console.log(
      JSON.stringify({
        mode: 'execute',
        imported: loaded.rowCount,
        report: path.join(runDir, 'report.json'),
        comparison: path.join(runDir, 'post-insert-comparison.json'),
      }),
    );
  }
} finally {
  if (targetTransaction && targetClient) await targetClient.query('ROLLBACK');
  targetClient?.release();
  await Promise.all([sourceConnection.end(), targetPool.end()]);
}

function isDeepEqual(left: unknown, right: unknown): boolean {
  try {
    assert.deepEqual(left, right);
    return true;
  } catch {
    return false;
  }
}
