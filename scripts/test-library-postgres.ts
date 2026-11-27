import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parse } from 'dotenv';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import type { PoolClient } from 'pg';

for (const file of ['.env.local', '.env']) {
  try {
    const values = parse(await readFile(file));
    for (const key of [
      'LIBRARY_DATABASE_URL',
      'LIBRARY_DATABASE_SSL',
      'DATABASE_URL',
      'DATABASE_SSL',
    ]) {
      if (process.env[key] === undefined && values[key] !== undefined)
        process.env[key] = values[key];
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

const { getLibraryDatabasePool, getDatabasePool } = await import('../src/db/index.js');
const libraryUrl = new URL(process.env.LIBRARY_DATABASE_URL ?? '');
const aiUrl = new URL(process.env.DATABASE_URL ?? '');
assert.notEqual(`${libraryUrl.host}/${libraryUrl.username}`, `${aiUrl.host}/${aiUrl.username}`);

const libraryPool = getLibraryDatabasePool();
const aiPool = getDatabasePool();
let client: PoolClient | undefined;
let transactionOpen = false;
const passed: string[] = [];

async function expectFailure(query: string, values: unknown[], code: string) {
  assert.ok(client);
  await client.query('SAVEPOINT expected_failure');
  try {
    await assert.rejects(client.query(query, values), (error: unknown) => {
      assert.equal((error as { code?: string }).code, code);
      return true;
    });
  } finally {
    await client.query('ROLLBACK TO SAVEPOINT expected_failure');
    await client.query('RELEASE SAVEPOINT expected_failure');
  }
}

const insert = `INSERT INTO library_acceptance_contents
  (id,title,type,platform,summary,why_recommend,score,score_labels,added_at,tags,languages,audiences,featured_order,created_at,updated_at)
  VALUES ($1,'Library acceptance','文章','Website','summary','reason','{}'::jsonb,'{}'::jsonb,$2,$3::text[],$4::text[],$5::text[],$6,$7,$7)`;
const row = (id: number, tags: string[] | null = [], featured: number | null = null) => [
  id,
  '2024-02-29',
  tags,
  [],
  [],
  featured,
  '2020-01-01T00:00:00Z',
];

try {
  const [libraryIdentity, aiIdentity] = await Promise.all([
    libraryPool.query(`SELECT inet_server_addr()::text AS address,
      to_regclass('public.contents')::text AS contents,
      to_regclass('drizzle.__drizzle_migrations')::text AS migrations`),
    aiPool.query(`SELECT inet_server_addr()::text AS address,
      to_regclass('public.contents')::text AS contents`),
  ]);
  assert.notEqual(libraryIdentity.rows[0].address, aiIdentity.rows[0].address);
  assert.equal(libraryIdentity.rows[0].contents, 'contents');
  assert.equal(aiIdentity.rows[0].contents, null);
  assert.ok(libraryIdentity.rows[0].migrations);
  passed.push('project isolation and runtime connections');

  const files = readMigrationFiles({ migrationsFolder: 'drizzle-library' });
  const migrations = await libraryPool.query(
    'SELECT hash, created_at FROM drizzle.__drizzle_migrations ORDER BY created_at',
  );
  assert.equal(migrations.rowCount, files.length);
  for (let i = 0; i < files.length; i++) {
    assert.equal(migrations.rows[i].hash, files[i].hash);
    assert.equal(Number(migrations.rows[i].created_at), files[i].folderMillis);
  }
  passed.push('applied migration history and SQL hash');

  client = await libraryPool.connect();
  await client.query('BEGIN');
  transactionOpen = true;
  await client.query(`CREATE TEMP TABLE library_acceptance_contents
    (LIKE public.contents INCLUDING ALL) ON COMMIT DROP`);
  await client.query(`CREATE TRIGGER contents_set_updated_at BEFORE UPDATE
    ON library_acceptance_contents FOR EACH ROW EXECUTE FUNCTION public.library_set_updated_at()`);

  const metadata =
    await client.query(`SELECT column_name,data_type,is_nullable,column_default,is_identity,identity_generation
    FROM information_schema.columns WHERE table_schema='public' AND table_name='contents'`);
  assert.equal(metadata.rowCount, 23);
  const idColumn = metadata.rows.find((item) => item.column_name === 'id');
  assert.equal(idColumn.is_identity, 'YES');
  assert.equal(idColumn.identity_generation, 'BY DEFAULT');
  const dateColumn = metadata.rows.find((item) => item.column_name === 'added_at');
  assert.equal(dateColumn.data_type, 'date');
  const trigger = await client.query(`SELECT 1 FROM pg_trigger
    WHERE tgrelid='public.contents'::regclass AND tgname='contents_set_updated_at'
      AND NOT tgisinternal`);
  assert.equal(trigger.rowCount, 1);
  const sequence = (
    await client.query(`SELECT pg_get_serial_sequence('public.contents','id') AS name`)
  ).rows[0].name as string;
  assert.ok(sequence);
  passed.push('23 columns, date and BY DEFAULT identity');

  await client.query(insert, row(2147483000, ['Science', 'science', 'é', 'e', 'a', 'a '], 1));
  const baseline = await client.query(`SELECT added_at::text AS date,author,homepage,time_cost,link,
    why_recommend_format,classic,tags,languages,audiences,created_at,updated_at
    FROM library_acceptance_contents WHERE id=2147483000`);
  assert.equal(baseline.rows[0].date, '2024-02-29');
  assert.equal(baseline.rows[0].author, '');
  assert.equal(baseline.rows[0].homepage, '');
  assert.equal(baseline.rows[0].time_cost, '');
  assert.equal(baseline.rows[0].link, null);
  assert.equal(baseline.rows[0].why_recommend_format, 'markdown_html');
  assert.equal(baseline.rows[0].classic, false);
  assert.deepEqual(baseline.rows[0].tags, ['Science', 'science', 'é', 'e', 'a', 'a ']);
  assert.deepEqual(baseline.rows[0].languages, []);
  assert.deepEqual(baseline.rows[0].audiences, []);
  await client.query(`UPDATE library_acceptance_contents SET author=NULL,homepage=NULL,time_cost=NULL,
    link='',why_recommend_format='legacy_html',why_recommend='<b>original</b>' WHERE id=2147483000`);
  const updated = await client.query(`SELECT author,homepage,time_cost,link,why_recommend_format,
    why_recommend,created_at,updated_at FROM library_acceptance_contents WHERE id=2147483000`);
  assert.equal(updated.rows[0].author, null);
  assert.equal(updated.rows[0].homepage, null);
  assert.equal(updated.rows[0].time_cost, null);
  assert.equal(updated.rows[0].link, '');
  assert.equal(updated.rows[0].why_recommend_format, 'legacy_html');
  assert.equal(updated.rows[0].why_recommend, '<b>original</b>');
  assert.equal(+updated.rows[0].created_at, +baseline.rows[0].created_at);
  assert.ok(+updated.rows[0].updated_at > +baseline.rows[0].updated_at);
  passed.push('date, defaults, NULL/empty values and update trigger');

  await expectFailure(insert, row(2147483001, ['same', 'same']), '23514');
  await expectFailure(insert, row(2147483002, ['x'.repeat(51)]), '23514');
  await expectFailure(
    'UPDATE library_acceptance_contents SET languages=ARRAY[NULL]::text[] WHERE id=2147483000',
    [],
    '23514',
  );
  await expectFailure(
    "UPDATE library_acceptance_contents SET tags='[0:0]={x}'::text[] WHERE id=2147483000",
    [],
    '23514',
  );
  await expectFailure(
    "UPDATE library_acceptance_contents SET tags=ARRAY[['x','y']]::text[] WHERE id=2147483000",
    [],
    '23514',
  );
  await expectFailure(insert, row(2147483006, [], 0), '23514');
  await expectFailure(insert, row(2147483007, [], 1), '23505');
  await expectFailure(
    insert,
    [2147483008, '2026-02-30', [], [], [], 2, '2020-01-01T00:00:00Z'],
    '22008',
  );
  passed.push('array, featured order and invalid date constraints');

  const rls = await client.query(`SELECT relrowsecurity,relforcerowsecurity
    FROM pg_class WHERE oid='public.contents'::regclass`);
  assert.equal(rls.rows[0].relrowsecurity, true);
  assert.equal(
    Number(
      (
        await client.query(`SELECT count(*) AS n FROM pg_policies
    WHERE schemaname='public' AND tablename='contents'`)
      ).rows[0].n,
    ),
    0,
  );
  passed.push('RLS enabled with no policies');
  for (const role of ['anon', 'authenticated']) {
    const exists = await client.query('SELECT 1 FROM pg_roles WHERE rolname=$1', [role]);
    if (!exists.rowCount) throw new Error(`Expected Supabase role ${role} is missing.`);
    await client.query('SAVEPOINT rls_role');
    try {
      await client.query(`SET LOCAL ROLE ${role}`);
      try {
        assert.equal(
          Number((await client.query('SELECT count(*) AS n FROM public.contents')).rows[0].n),
          0,
        );
      } catch (error) {
        assert.equal((error as { code?: string }).code, '42501');
      }
      passed.push(`${role} cannot read the test row`);
    } finally {
      await client.query('ROLLBACK TO SAVEPOINT rls_role');
      await client.query('RELEASE SAVEPOINT rls_role');
    }
  }

  await client.query(`CREATE TEMP TABLE library_sequence_contents
    (LIKE public.contents INCLUDING ALL) ON COMMIT DROP`);
  await client.query(`INSERT INTO library_sequence_contents
    (id,title,type,platform,summary,why_recommend,score,score_labels,added_at)
    VALUES (1001,'sequence','文章','Website','s','r','{}','{}','2024-02-29')`);
  const tempSequence = (
    await client.query(`SELECT pg_get_serial_sequence('library_sequence_contents','id') AS name`)
  ).rows[0].name as string;
  assert.ok(tempSequence);
  await client.query(`SELECT setval($1, (SELECT max(id) FROM library_sequence_contents), true)`, [
    tempSequence,
  ]);
  const nextId = await client.query(`INSERT INTO library_sequence_contents
    (title,type,platform,summary,why_recommend,score,score_labels,added_at)
    VALUES ('next','文章','Website','s','r','{}','{}','2024-02-29') RETURNING id`);
  assert.equal(nextId.rows[0].id, 1002);
  passed.push('historical ID and sequence alignment on temporary table');

  await client.query('ROLLBACK');
  transactionOpen = false;
  passed.push('temporary test tables rolled back without business data writes');
  console.log(JSON.stringify({ status: 'passed', checks: passed }));
} finally {
  if (transactionOpen && client) await client.query('ROLLBACK');
  client?.release();
  await Promise.all([libraryPool.end(), aiPool.end()]);
}
