import { adminApiError } from '@/lib/admin-auth.js';
import { searchProcessedContents } from '@/lib/content-search.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'no-store' };

export async function GET(request: Request): Promise<Response> {
  const denied = await adminApiError(request);
  if (denied) return denied;
  const params = new URL(request.url).searchParams;
  const q = params.get('q')?.trim() ?? '';
  const pageText = params.get('page') ?? '1';
  const page = Number(pageText);
  if (
    params.has('pageSize') ||
    params.getAll('q').length !== 1 ||
    params.getAll('page').length > 1 ||
    !q ||
    q.length > 200 ||
    !/^[1-9]\d*$/.test(pageText) ||
    !Number.isSafeInteger(page) ||
    !Number.isSafeInteger((page - 1) * 30)
  ) {
    return Response.json({ error: 'Search parameters are invalid.' }, { status: 400, headers });
  }
  try {
    return Response.json(await searchProcessedContents(q, page), { headers });
  } catch (error) {
    console.error('Unable to search processed contents.', error);
    return Response.json({ error: 'Content search failed.' }, { status: 500, headers });
  }
}
