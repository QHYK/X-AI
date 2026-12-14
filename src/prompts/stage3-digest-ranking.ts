/** Dynamic business input and historical metadata only; Prompt text is loaded from the database. */
export type Stage3DigestRankingCandidate = {
  id: string;
  title: string;
  summary: string;
  source: string;
  publication?: string | null;
  unit_type?: 'company_group';
  group_id?: string;
  company?: string;
  sources?: string[];
  member_count?: number;
  members?: Array<{ id: string; title: string; summary: string; source: string }>;
};
export type Stage3DigestRankingInput = {
  category: string;
  candidates: Stage3DigestRankingCandidate[];
};
export const STAGE3_DIGEST_RANKING_PROMPT_VERSION = 'v3';
export function buildStage3DigestRankingUserPrompt(
  input: Stage3DigestRankingInput,
  memoryContext?: string,
): string {
  return JSON.stringify({ ...input, ...(memoryContext ? { memory: memoryContext } : {}) }, null, 2);
}
