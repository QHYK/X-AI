import { adminApiError } from '@/lib/admin-auth.js';
import {
  checkAssetName,
  downloadRemoteImage,
  LibraryAssetError,
  parseAssetKind,
  processLibraryImage,
} from '@/lib/library-assets.js';
import { libraryDenied, libraryError, libraryJson } from '@/lib/library-http.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_MULTIPART_BYTES = 11 * 1024 * 1024;

function assetFailure(error: unknown, operation: string): Response {
  if (error instanceof LibraryAssetError) {
    return libraryJson({ error: error.message }, error.status);
  }
  return libraryError(error, operation);
}

async function limitedForm(request: Request): Promise<FormData> {
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('multipart/form-data;')) {
    throw new LibraryAssetError('Content-Type must be multipart/form-data.', 415);
  }
  if (Number(request.headers.get('content-length')) > MAX_MULTIPART_BYTES) {
    throw new LibraryAssetError('Upload exceeds 10 MiB.', 413);
  }
  if (!request.body) throw new LibraryAssetError('Image request is empty.', 400);
  const reader = request.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_MULTIPART_BYTES) {
        await reader.cancel();
        throw new LibraryAssetError('Upload exceeds 10 MiB.', 413);
      }
      parts.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  try {
    return await new Request(request.url, {
      method: 'POST',
      headers: { 'Content-Type': request.headers.get('content-type')! },
      body: Buffer.concat(parts),
    }).formData();
  } catch {
    throw new LibraryAssetError('Invalid multipart image request.', 400);
  }
}

export async function GET(request: Request): Promise<Response> {
  const denied = await adminApiError(request);
  if (denied) return libraryDenied(denied);
  try {
    const params = new URL(request.url).searchParams;
    if (
      [...params.keys()].some((key) => !['kind', 'name'].includes(key)) ||
      params.getAll('kind').length !== 1 ||
      params.getAll('name').length !== 1
    ) {
      throw new LibraryAssetError('Invalid image check parameters.', 400);
    }
    const conflicts = await checkAssetName(parseAssetKind(params.get('kind')), params.get('name'));
    return libraryJson({ available: conflicts.length === 0, conflicts });
  } catch (error) {
    return assetFailure(error, 'image name check');
  }
}

export async function POST(request: Request): Promise<Response> {
  const denied = await adminApiError(request);
  if (denied) return libraryDenied(denied);
  try {
    const form = await limitedForm(request);
    for (const key of form.keys()) {
      if (!['kind', 'name', 'file', 'url'].includes(key) || form.getAll(key).length !== 1) {
        throw new LibraryAssetError('Invalid image request fields.', 400);
      }
    }
    const kind = parseAssetKind(form.get('kind'));
    const file = form.get('file');
    const url = form.get('url');
    const name = form.get('name');
    if (name !== null && typeof name !== 'string') {
      throw new LibraryAssetError('Invalid image filename.', 400);
    }
    if ((file !== null && !(file instanceof File)) || (url !== null && typeof url !== 'string')) {
      throw new LibraryAssetError('Invalid image source.', 400);
    }
    if (file instanceof File === (typeof url === 'string' && url !== '')) {
      throw new LibraryAssetError('Choose either a local file or a remote URL.', 400);
    }
    let bytes: Buffer;
    let filename: string;
    if (file instanceof File) {
      if (file.size > 10 * 1024 * 1024) throw new LibraryAssetError('Upload exceeds 10 MiB.', 413);
      bytes = Buffer.from(await file.arrayBuffer());
      filename = file.name;
    } else {
      const remote = await downloadRemoteImage(url as string);
      bytes = remote.bytes;
      filename = remote.filename;
    }
    const saved = await processLibraryImage(kind, bytes, filename, name ?? undefined);
    return libraryJson(saved, 201);
  } catch (error) {
    return assetFailure(error, 'image upload');
  }
}
