import type { Pool, PoolClient } from 'pg';

export type CompanyRankingRow = {
  processedContentId: string;
  category: string;
  title: string;
  summary: string | null;
  source: string;
  sourcePriority: string;
  url: string | null;
};
export type CompanyRankingGroup = {
  id: string;
  company: string;
  hint: string;
  summary: string;
  members: CompanyRankingRow[];
  changed: boolean;
  representativeId: string;
};
export type CompanyRankingSnapshot = {
  id: string | null;
  groups: CompanyRankingGroup[];
};

/** The latest Stage 2 attempt is the only eligible snapshot; an older success cannot leak into a failed retry. */
export async function validateCompanyRankingMembership(
  pool: Pool,
  dailyDate: string,
  rows: CompanyRankingRow[],
): Promise<CompanyRankingSnapshot> {
  const selected = await pool.query<{
    id: string;
    grouping_status: string;
    publication_status: string;
  }>(
    `
    select s.id, s.grouping_status, s.publication_status from company_group_snapshots s
    where s.daily_date=$1::date and s.stage2_run_id=(
      select id from pipeline_runs where daily_date=$1::date and step='stage2'
      order by started_at desc,id desc limit 1)
    order by s.created_at desc,s.id desc limit 1`,
    [dailyDate],
  );
  const snapshot = selected.rows[0];
  if (!snapshot || snapshot.grouping_status !== 'success')
    return { id: snapshot?.id ?? null, groups: [] };
  const memberships = await pool.query<{
    group_id: string;
    company: string;
    hint: string;
    summary: string;
    member_id: string;
  }>(
    `
    select g.id as group_id,g.company,g.hint,g.ranking_summary as summary,
           gi.processed_content_id as member_id
    from company_groups g join company_group_items gi on gi.company_group_id=g.id
    where g.snapshot_id=$1::uuid order by g.id,gi.processed_content_id`,
    [snapshot.id],
  );
  const eligible = new Map(
    rows.filter((row) => row.category === 'Company').map((row) => [row.processedContentId, row]),
  );
  const grouped = new Map<string, typeof memberships.rows>();
  for (const member of memberships.rows) {
    const list = grouped.get(member.group_id) ?? [];
    list.push(member);
    grouped.set(member.group_id, list);
  }
  const groups: CompanyRankingGroup[] = [];
  const client = await pool.connect();
  try {
    await client.query('begin');
    for (const [id, original] of grouped) {
      const members = original
        .flatMap((member) => {
          const row = eligible.get(member.member_id);
          return row ? [row] : [];
        })
        .sort((a, b) => rows.indexOf(a) - rows.indexOf(b));
      const validIds = members.map((row) => row.processedContentId);
      await client.query(
        `update company_group_items set active=(processed_content_id=any($2::uuid[]))
        where company_group_id=$1::uuid`,
        [id, validIds],
      );
      const representativeId = validIds[0] ?? null;
      await client.query(
        `update company_groups set representative_content_id=$2::uuid,updated_at=now()
        where id=$1::uuid`,
        [id, members.length >= 2 ? representativeId : null],
      );
      if (selected.rows[0].publication_status === 'published' && members.length !== original.length)
        await client.query(
          `update company_groups set publication_status='fallback',updated_at=now()
          where id=$1::uuid`,
          [id],
        );
      if (members.length < 2) continue;
      groups.push({
        id,
        company: original[0]!.company,
        hint: original[0]!.hint,
        summary: original[0]!.summary,
        members,
        changed: members.length !== original.length,
        representativeId: representativeId!,
      });
    }
    await client.query('commit');
  } catch (error) {
    await client.query('rollback');
    throw error;
  } finally {
    client.release();
  }
  return { id: snapshot.id, groups };
}

/** Called inside the same transaction as Company Digest ranks and their checkpoint. */
export async function persistCompanyGroupRanks(
  client: Pick<PoolClient, 'query'>,
  snapshot: CompanyRankingSnapshot,
  rankings: Array<{ groupId: string; rank: number }>,
) {
  if (!snapshot.id) return;
  await client.query(
    `update company_groups set ai_rank=null,display_rank=null,updated_at=now()
    where snapshot_id=$1::uuid and not (id=any($2::uuid[]))`,
    [snapshot.id, rankings.map((ranking) => ranking.groupId)],
  );
  for (const { groupId, rank } of rankings) {
    await client.query(
      `update company_groups set ai_rank=$2,
       display_rank=case when display_rank is null or display_rank=ai_rank then $2 else display_rank end,
       updated_at=now()
      where id=$1::uuid and snapshot_id=$3::uuid`,
      [groupId, rank, snapshot.id],
    );
  }
}
