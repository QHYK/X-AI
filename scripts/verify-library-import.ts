import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parse } from 'dotenv';

const planPath = process.argv.find((arg) => arg.startsWith('--plan='))?.slice('--plan='.length);
if (!planPath || process.argv.slice(2).some((arg) => !arg.startsWith('--plan='))) {
  throw new Error('Use --plan=<approved dry-run plan path>.');
}
const plan = JSON.parse(await readFile(planPath, 'utf8')) as {
  sourceHash: string;
  issues: string[];
  items: Array<Record<string, unknown> & { id: number }>;
};
assert.equal(plan.issues.length, 0, 'Approved plan has issues.');
assert.equal(plan.items.length, 54, 'Expected 54 approved records.');

for (const file of ['.env.local', '.env']) {
  try {
    const values = parse(await readFile(file));
    for (const key of ['LIBRARY_DATABASE_URL', 'LIBRARY_DATABASE_SSL']) {
      if (process.env[key] === undefined && values[key] !== undefined) {
        process.env[key] = values[key];
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

const { getLibraryDatabasePool } = await import('../src/db/index.js');
const pool = getLibraryDatabasePool();
const columns = [
  'id',
  'title',
  'type',
  'platform',
  'author',
  'link',
  'homepage',
  'summary',
  'why_recommend',
  'why_recommend_format',
  'time_cost',
  'classic',
  'score',
  'score_labels',
  'added_at',
  'tags',
  'languages',
  'audiences',
  'cover_path',
  'icon_path',
  'featured_order',
  'created_at',
  'updated_at',
];
try {
  const metadata = await pool.query(
    `SELECT column_name FROM information_schema.columns
      WHERE table_schema='public' AND table_name='contents'`,
  );
  assert.deepEqual(
    metadata.rows.map((row) => row.column_name).sort(),
    [...columns].sort(),
    'The 23-column schema differs from the approved shape.',
  );
  const loaded = await pool.query(`SELECT id,title,type,platform,author,link,homepage,
    summary,why_recommend,why_recommend_format,time_cost,classic,score,score_labels,
    added_at::text AS added_at,tags,languages,audiences,cover_path,icon_path,
    featured_order,created_at,updated_at FROM public.contents ORDER BY id`);
  assert.equal(loaded.rowCount, plan.items.length, 'Imported row count differs from plan.');
  const comparedFields = Object.keys(plan.items[0]);
  for (let i = 0; i < plan.items.length; i++) {
    const expected = plan.items[i];
    const actual = loaded.rows[i];
    assert.equal(actual.id, expected.id, `Historical ID differs at row ${i}.`);
    for (const field of comparedFields) {
      assert.deepEqual(actual[field], expected[field], `ID ${expected.id}: ${field} differs.`);
    }
    assert.ok(actual.created_at instanceof Date, `ID ${expected.id}: created_at missing.`);
    assert.ok(actual.updated_at instanceof Date, `ID ${expected.id}: updated_at missing.`);
  }
  const id53 = loaded.rows.find((row) => row.id === 53);
  assert.equal(id53?.added_at, '2026-06-02');
  assert.equal(id53?.why_recommend_format, 'legacy_html');
  assert.match(id53?.why_recommend ?? '', /<[^>]+>/);
  const featured = loaded.rows
    .filter((row) => row.featured_order !== null)
    .map((row) => ({ id: row.id, order: row.featured_order }));
  assert.deepEqual(featured, [
    { id: 2, order: 3 },
    { id: 3, order: 2 },
    { id: 15, order: 1 },
  ]);
  const sequence = await pool.query('SELECT last_value,is_called FROM public.contents_id_seq');
  const maxId = Math.max(...plan.items.map((item) => item.id));
  assert.equal(Number(sequence.rows[0].last_value), maxId);
  assert.equal(sequence.rows[0].is_called, true);
  console.log(
    JSON.stringify({
      verified: true,
      records: loaded.rowCount,
      columns: metadata.rowCount,
      fieldsPerRecord: comparedFields.length,
      ids: { min: loaded.rows[0].id, max: maxId },
      arrays: {
        tags: loaded.rows.reduce((n, row) => n + row.tags.length, 0),
        languages: loaded.rows.reduce((n, row) => n + row.languages.length, 0),
        audiences: loaded.rows.reduce((n, row) => n + row.audiences.length, 0),
      },
      resources: {
        covers: loaded.rows.filter((row) => row.cover_path !== null).length,
        icons: loaded.rows.filter((row) => row.icon_path !== null).length,
      },
      featured,
      identitySequence: { lastValue: maxId, nextValue: maxId + 1 },
    }),
  );
} finally {
  await pool.end();
}
