import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parse } from 'dotenv';
import { parseLibraryWriteInput, type LibraryWriteInput } from '../src/lib/library-contracts.js';
import {
  createLibraryContent,
  deleteLibraryContent,
  libraryRow,
  updateLibraryContent,
} from '../src/lib/library-contents.js';
import { libraryError } from '../src/lib/library-http.js';

for (const file of ['.env.local', '.env']) {
  try {
    const values = parse(await readFile(file));
    for (const key of ['LIBRARY_DATABASE_URL', 'LIBRARY_DATABASE_SSL']) {
      if (process.env[key] === undefined && values[key] !== undefined)
        process.env[key] = values[key];
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

const { getLibraryDatabasePool } = await import('../src/db/index.js');
const pool = getLibraryDatabasePool();
const client = await pool.connect();
let transaction = false;
const fixture = (title: string, order: number | null): LibraryWriteInput =>
  parseLibraryWriteInput({
    title,
    type: '文章',
    platform: 'Website',
    author: '',
    link: null,
    homepage: '',
    summary: '',
    why_recommend: '**test**',
    why_recommend_format: 'markdown_html',
    time_cost: null,
    classic: false,
    score: {},
    score_labels: {},
    added_at: '2024-02-29',
    tags: ['Science', 'science'],
    languages: [],
    audiences: [],
    cover_path: null,
    icon_path: null,
    featured_order: order,
  });
try {
  await client.query('BEGIN');
  transaction = true;
  await client.query(`CREATE TEMP TABLE contents
    (LIKE public.contents INCLUDING ALL) ON COMMIT DROP`);
  await client.query(`CREATE TRIGGER contents_set_updated_at BEFORE UPDATE ON contents
    FOR EACH ROW EXECUTE FUNCTION public.library_set_updated_at()`);
  const first = await createLibraryContent(client, fixture('First', 1));
  const second = await createLibraryContent(client, fixture('Second', 2));
  assert.equal(first.id, 1);
  assert.equal(second.id, 2);
  assert.equal((await libraryRow(client, first.id))?.title, 'First');
  await client.query('SAVEPOINT occupied');
  try {
    await assert.rejects(
      updateLibraryContent(client, first.id, fixture('Changed', 2)),
      (error: unknown) => {
        assert.equal((error as { code?: string }).code, '23505');
        assert.equal(
          libraryError(
            { code: '23505', constraint: 'contents_featured_order_unique' },
            'featured test',
          ).status,
          409,
        );
        return true;
      },
    );
  } finally {
    await client.query('ROLLBACK TO SAVEPOINT occupied');
    await client.query('RELEASE SAVEPOINT occupied');
  }
  assert.equal((await libraryRow(client, first.id))?.title, 'First');
  assert.equal((await libraryRow(client, first.id))?.featured_order, 1);
  assert.equal((await libraryRow(client, second.id))?.featured_order, 2);
  const updated = await updateLibraryContent(client, first.id, fixture('Changed', 3));
  assert.equal(updated?.title, 'Changed');
  assert.equal(updated?.featured_order, 3);
  assert.ok(updated?.updated_at instanceof Date);
  assert.equal(await deleteLibraryContent(client, second.id), true);
  assert.equal(await deleteLibraryContent(client, second.id), false);
  assert.equal(await updateLibraryContent(client, second.id, fixture('Missing', null)), null);
  await client.query('ROLLBACK');
  transaction = false;
  console.log('Library CRUD and featured-order transaction tests passed on temporary table.');
} finally {
  if (transaction) await client.query('ROLLBACK');
  client.release();
  await pool.end();
}
