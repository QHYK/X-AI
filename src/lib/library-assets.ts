import { lookup } from 'node:dns/promises';
import { open, readdir, realpath, unlink } from 'node:fs/promises';
import { isIP } from 'node:net';
import path from 'node:path';
import ipaddr from 'ipaddr.js';
import sharp, { type Metadata } from 'sharp';
import { Agent, request } from 'undici';

export type LibraryAssetKind = 'cover' | 'icon';

const folders: Record<LibraryAssetKind, string> = {
  cover: 'covers',
  icon: 'icons/notion',
};
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_PIXELS = 40_000_000;
const DOWNLOAD_TIMEOUT_MS = 12_000;
const MAX_REDIRECTS = 3;

export class LibraryAssetError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 409 | 413 | 415 | 503,
  ) {
    super(message);
  }
}

export function parseAssetKind(value: unknown): LibraryAssetKind {
  if (value === 'cover' || value === 'icon') return value;
  throw new LibraryAssetError('Choose Cover or Icon.', 400);
}

export function validateAssetName(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !value ||
    value.trim() !== value ||
    value === '.' ||
    value === '..' ||
    value.startsWith('.') ||
    value.endsWith('.') ||
    [...value].length > 120 ||
    Buffer.byteLength(`${value}.webp`, 'utf8') > 255 ||
    /[\\/%?#:\u0000-\u001f\u007f]/u.test(value)
  ) {
    throw new LibraryAssetError('Invalid image filename.', 400);
  }
  return value;
}

export function suggestedAssetName(filename: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(filename);
  } catch {
    return null;
  }
  const extension = path.extname(decoded).toLowerCase();
  const stem = ['.jpg', '.jpeg', '.png', '.webp'].includes(extension)
    ? decoded.slice(0, -extension.length)
    : decoded;
  try {
    return validateAssetName(stem);
  } catch {
    return null;
  }
}

export function suggestedRemoteName(value: string): string | null {
  try {
    const url = new URL(value);
    return suggestedAssetName(url.pathname.split('/').at(-1) ?? '');
  } catch {
    return null;
  }
}

async function assetDirectory(kind: LibraryAssetKind): Promise<string> {
  const configured = process.env.LIBRARY_ASSET_ROOT;
  if (!configured || !path.isAbsolute(configured)) {
    throw new LibraryAssetError('Image storage is unavailable.', 503);
  }
  try {
    const root = await realpath(/*turbopackIgnore: true*/ configured);
    const directory = await realpath(
      /*turbopackIgnore: true*/ path.join(/*turbopackIgnore: true*/ root, folders[kind]),
    );
    if (!directory.startsWith(`${root}${path.sep}`))
      throw new Error('Asset directory escaped root.');
    return directory;
  } catch {
    throw new LibraryAssetError('Image storage is unavailable.', 503);
  }
}

export async function checkAssetName(kind: LibraryAssetKind, value: unknown): Promise<string[]> {
  const name = validateAssetName(value);
  const directory = await assetDirectory(kind);
  const entries = await readdir(/*turbopackIgnore: true*/ directory);
  return entries.filter((entry) => path.parse(entry).name === name || entry === name);
}

export function assertRemoteImageUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new LibraryAssetError('Invalid image URL.', 400);
  }
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    !url.hostname ||
    url.username ||
    url.password
  ) {
    throw new LibraryAssetError('Image URL must be public HTTP or HTTPS.', 400);
  }
  return url;
}

export function isPublicAssetAddress(address: string): boolean {
  try {
    return ipaddr.process(address).range() === 'unicast';
  } catch {
    return false;
  }
}

async function publicAddress(hostname: string): Promise<{ address: string; family: number }> {
  const literal = hostname.replace(/^\[|\]$/g, '');
  if (isIP(literal)) {
    if (!isPublicAssetAddress(literal))
      throw new LibraryAssetError('Image host is not public.', 400);
    return { address: literal, family: isIP(literal) };
  }
  let addresses: Array<{ address: string; family: number }>;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    addresses = await Promise.race([
      lookup(hostname, { all: true, verbatim: true }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('DNS timeout')), DOWNLOAD_TIMEOUT_MS);
      }),
    ]);
  } catch {
    throw new LibraryAssetError('Image host could not be resolved.', 400);
  } finally {
    if (timer) clearTimeout(timer);
  }
  if (!addresses.length || addresses.some((entry) => !isPublicAssetAddress(entry.address))) {
    throw new LibraryAssetError('Image host is not public.', 400);
  }
  return addresses[0]!;
}

export async function downloadRemoteImage(value: string): Promise<{
  bytes: Buffer;
  filename: string;
}> {
  let url = assertRemoteImageUrl(value);
  const deadline = AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS);
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
    const pinned = await publicAddress(url.hostname);
    const dispatcher = new Agent({
      connect: {
        lookup: (_hostname, options, callback) => {
          const all = typeof options === 'object' && options !== null && options.all === true;
          callback(null, all ? [pinned] : pinned.address, pinned.family);
        },
      },
    });
    try {
      const response = await request(url, {
        dispatcher,
        method: 'GET',
        signal: deadline,
        headers: { Accept: 'image/jpeg,image/png,image/webp' },
        headersTimeout: DOWNLOAD_TIMEOUT_MS,
        bodyTimeout: DOWNLOAD_TIMEOUT_MS,
      });
      if ([301, 302, 303, 307, 308].includes(response.statusCode)) {
        const location = response.headers.location;
        response.body.on('error', () => {}); // Expected when aborting a redirect body.
        response.body.destroy();
        if (!location || redirects === MAX_REDIRECTS) {
          throw new LibraryAssetError('Image URL redirects too many times.', 400);
        }
        url = assertRemoteImageUrl(new URL(String(location), url).toString());
        continue;
      }
      if (response.statusCode !== 200) {
        response.body.on('error', () => {});
        response.body.destroy();
        throw new LibraryAssetError('Image download failed.', 400);
      }
      const declared = Number(response.headers['content-length']);
      if (declared > MAX_IMAGE_BYTES) {
        response.body.on('error', () => {});
        response.body.destroy();
        throw new LibraryAssetError('Image exceeds 10 MiB.', 413);
      }
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of response.body) {
        size += chunk.length;
        if (size > MAX_IMAGE_BYTES) throw new LibraryAssetError('Image exceeds 10 MiB.', 413);
        chunks.push(Buffer.from(chunk));
      }
      return { bytes: Buffer.concat(chunks), filename: url.pathname.split('/').at(-1) ?? '' };
    } catch (error) {
      if (error instanceof LibraryAssetError) throw error;
      throw new LibraryAssetError('Image download failed.', 400);
    } finally {
      dispatcher.destroy();
    }
  }
  throw new LibraryAssetError('Image URL redirects too many times.', 400);
}

export async function processLibraryImage(
  kind: LibraryAssetKind,
  bytes: Buffer,
  sourceFilename: string,
  requestedName?: string,
): Promise<{ path: string; originalPath: string; previewDataUrl: string }> {
  if (!bytes.length || bytes.length > MAX_IMAGE_BYTES) {
    throw new LibraryAssetError('Image must be at most 10 MiB.', 413);
  }
  const name = validateAssetName(requestedName ?? suggestedAssetName(sourceFilename));
  let metadata: Metadata;
  try {
    metadata = await sharp(bytes, { limitInputPixels: MAX_PIXELS, failOn: 'error' }).metadata();
    if (
      !['jpeg', 'png', 'webp'].includes(metadata.format) ||
      !metadata.width ||
      !metadata.height ||
      metadata.width * metadata.height > MAX_PIXELS ||
      (metadata.pages ?? 1) > 1
    ) {
      throw new LibraryAssetError('Only still JPEG, PNG and WebP images are supported.', 415);
    }
    await sharp(bytes, { limitInputPixels: MAX_PIXELS, failOn: 'error' }).stats();
  } catch (error) {
    if (error instanceof LibraryAssetError) throw error;
    throw new LibraryAssetError('Image could not be decoded.', 415);
  }
  if (metadata.format === 'webp' && metadata.orientation && metadata.orientation !== 1) {
    throw new LibraryAssetError(
      'Oriented WebP cannot be stored without changing its original bytes.',
      415,
    );
  }
  if (
    metadata.format === 'webp' &&
    Math.max(metadata.width, metadata.height) > (kind === 'cover' ? 2048 : 256)
  ) {
    throw new LibraryAssetError('WebP exceeds the allowed image dimensions.', 415);
  }
  const extension = metadata.format === 'jpeg' ? '.jpg' : `.${metadata.format}`;
  const directory = await assetDirectory(kind);
  if ((await checkAssetName(kind, name)).length) {
    throw new LibraryAssetError('Image filename already exists.', 409);
  }
  let webp = bytes;
  if (metadata.format !== 'webp') {
    try {
      const image = sharp(bytes, { limitInputPixels: MAX_PIXELS, failOn: 'error' })
        .rotate()
        .resize({
          width: kind === 'cover' ? 2048 : 256,
          height: kind === 'cover' ? 2048 : 256,
          fit: 'inside',
          withoutEnlargement: true,
        });
      webp = await (kind === 'icon'
        ? image.webp({ lossless: true }).toBuffer()
        : image.webp({ quality: 80 }).toBuffer());
    } catch {
      throw new LibraryAssetError('Image conversion failed.', 415);
    }
  }
  const originalFilename = `${name}${extension}`;
  const webpFilename = `${name}.webp`;
  const created: string[] = [];
  try {
    for (const [filename, content] of [
      [originalFilename, bytes],
      ...(originalFilename === webpFilename ? [] : [[webpFilename, webp]]),
    ] as [string, Buffer][]) {
      const destination = path.join(/*turbopackIgnore: true*/ directory, filename);
      const handle = await open(/*turbopackIgnore: true*/ destination, 'wx', 0o644);
      created.push(destination);
      try {
        await handle.writeFile(content);
      } finally {
        await handle.close();
      }
    }
  } catch (error) {
    await Promise.allSettled(created.map((filename) => unlink(/*turbopackIgnore: true*/ filename)));
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new LibraryAssetError('Image filename already exists.', 409);
    }
    throw new LibraryAssetError('Image storage failed.', 503);
  }
  const prefix = `/${folders[kind]}/`;
  return {
    path: `${prefix}${webpFilename}`,
    originalPath: `${prefix}${originalFilename}`,
    previewDataUrl: `data:image/webp;base64,${webp.toString('base64')}`,
  };
}
