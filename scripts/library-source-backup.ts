import mysql from 'mysql2';

type SourceBackup = {
  ddl: Record<string, string>;
  contents: Record<string, unknown>[];
  tags: Array<{ content_id: number; value: string }>;
  languages: Array<{ content_id: number; value: string }>;
  audiences: Array<{ content_id: number; value: string }>;
};

/** Rebuilds the four source tables in a new, empty MySQL database. Never targets the source. */
export function createSourceRestoreSql(source: SourceBackup): string {
  const tables = ['contents', 'content_tags', 'content_languages', 'content_audiences'];
  const lines = ['SET NAMES utf8mb4;', 'START TRANSACTION;'];
  for (const table of tables) {
    const ddl = source.ddl[table];
    if (!ddl?.startsWith(`CREATE TABLE \`${table}\``)) {
      throw new Error(`Invalid backup DDL for ${table}.`);
    }
    lines.push(`${ddl};`);
  }

  const contentColumns = [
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
    'classic',
    'score',
    'score_labels',
    'added_at',
  ];
  for (const item of source.contents) {
    const values = contentColumns.map((column) => {
      const value =
        column === 'score' || column === 'score_labels' ? item[`${column}_json`] : item[column];
      if (value === undefined) throw new Error(`Missing backup field ${column}.`);
      if (value !== null && typeof value !== 'string' && typeof value !== 'number') {
        throw new Error(`Invalid backup field ${column}.`);
      }
      return mysql.escape(value);
    });
    lines.push(
      `INSERT INTO \`contents\` (${contentColumns.map((name) => `\`${name}\``).join(',')}) VALUES (${values.join(',')});`,
    );
  }
  for (const [table, column, rows] of [
    ['content_tags', 'tag', source.tags],
    ['content_languages', 'language', source.languages],
    ['content_audiences', 'audience', source.audiences],
  ] as const) {
    for (const row of rows) {
      lines.push(
        `INSERT INTO \`${table}\` (\`content_id\`,\`${column}\`) VALUES (${mysql.escape(row.content_id)},${mysql.escape(row.value)});`,
      );
    }
  }
  lines.push('COMMIT;', '');
  return lines.join('\n');
}
