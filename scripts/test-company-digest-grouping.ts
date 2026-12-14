import assert from 'node:assert/strict';
import {
  CompanyGroupingOutput,
  validateCompanyGroups,
  type CompanyCandidate,
} from '../src/processing/company-grouping.js';
import {
  validateCompanyRankingMembership,
  type CompanyRankingRow,
} from '../src/processing/company-ranking.js';

const ids = [
  '11111111-1111-4111-8111-111111111111',
  '22222222-2222-4222-8222-222222222222',
  '33333333-3333-4333-8333-333333333333',
];
const candidates: CompanyCandidate[] = ids.map((id) => ({
  id,
  title: id,
  summary: '',
  entities: [],
  source: 'Source',
  url: null,
}));
const grouping = (members: string[][]) =>
  CompanyGroupingOutput.parse({
    groups: members.map((member_ids) => ({
      company: 'Nvidia',
      hint: 'News',
      summary: 'Facts',
      member_ids,
    })),
  });
assert.deepEqual(validateCompanyGroups(grouping([]), candidates).groups, []);
assert.equal(validateCompanyGroups(grouping([[ids[0]!, ids[1]!]]), candidates).groups.length, 1);
assert.throws(() => validateCompanyGroups(grouping([[ids[0]!, ids[0]!]]), candidates), /unique/);
assert.throws(
  () =>
    validateCompanyGroups(
      grouping([
        [ids[0]!, ids[1]!],
        [ids[1]!, ids[2]!],
      ]),
      candidates,
    ),
  /assigned twice/,
);
assert.throws(
  () =>
    validateCompanyGroups(
      grouping([[ids[0]!, '44444444-4444-4444-8444-444444444444']]),
      candidates,
    ),
  /Unknown/,
);
assert.throws(() => grouping([[ids[0]!]]));

const rows: CompanyRankingRow[] = ids.map((processedContentId) => ({
  processedContentId,
  category: 'Company',
  title: processedContentId,
  summary: '',
  source: 'Source',
  sourcePriority: 'normal',
  url: null,
}));
async function validate(eligible: CompanyRankingRow[]) {
  const statements: string[] = [];
  const client = {
    async query(statement: string) {
      statements.push(statement);
      return { rows: [] };
    },
    release() {},
  };
  const pool = {
    async query(statement: string) {
      if (statement.includes('from company_group_snapshots'))
        return { rows: [{ id: ids[0], grouping_status: 'success', publication_status: 'draft' }] };
      return {
        rows: ids.map((member_id) => ({
          group_id: ids[1],
          company: 'Nvidia',
          hint: 'Old hint',
          summary: 'Old facts',
          member_id,
        })),
      };
    },
    async connect() {
      return client;
    },
  } as unknown as Parameters<typeof validateCompanyRankingMembership>[0];
  const result = await validateCompanyRankingMembership(pool, '2026-12-14', eligible);
  return { result, statements };
}
const all = await validate(rows);
assert.equal(all.result.groups.length, 1);
assert.equal(all.result.groups[0]!.changed, false);
const partial = await validate(rows.slice(0, 2));
assert.equal(partial.result.groups.length, 1);
assert.equal(partial.result.groups[0]!.changed, true);
assert.equal(partial.result.groups[0]!.members.length, 2);
assert.equal((await validate(rows.slice(0, 1))).result.groups.length, 0);
assert.equal((await validate([])).result.groups.length, 0);
assert.ok(partial.statements.some((query) => query.includes('set active=')));
console.log('Company grouping output and post-consolidation membership checks passed.');
