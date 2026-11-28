import assert from 'node:assert/strict';
import { readFile, readdir, mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';

const root = await mkdtemp(path.join(os.tmpdir(), 'x-ai-library-assets-'));
process.env.LIBRARY_ASSET_ROOT = root;
process.env.ADMIN_SESSION_DIR = path.join(root, 'sessions');
process.env.ADMIN_COOKIE_SECURE = 'false';
await mkdir(path.join(root, 'covers'));
await mkdir(path.join(root, 'icons', 'notion'), { recursive: true });

const assets = await import('../src/lib/library-assets.js');
const origin = 'http://localhost:3000';

try {
  const jpeg = await sharp({ create: { width: 80, height: 40, channels: 3, background: 'red' } })
    .jpeg()
    .toBuffer();
  const png = await sharp({
    create: { width: 3000, height: 1000, channels: 4, background: '#0088ff80' },
  })
    .png()
    .toBuffer();
  const nativeWebp = await sharp({
    create: { width: 60, height: 30, channels: 4, background: '#0088ff80' },
  })
    .webp()
    .toBuffer();
  const oversizedWebp = await sharp(png).webp().toBuffer();
  const orientedJpeg = await sharp(jpeg).withMetadata({ orientation: 6 }).jpeg().toBuffer();

  const first = await assets.processLibraryImage('cover', jpeg, 'first.jpg', '测试 封面');
  assert.equal(first.path, '/covers/测试 封面.webp');
  assert.deepEqual(await readFile(path.join(root, 'covers', '测试 封面.jpg')), jpeg);
  assert.equal(
    (await sharp(await readFile(path.join(root, 'covers', '测试 封面.webp'))).metadata()).format,
    'webp',
  );
  assert.deepEqual((await assets.checkAssetName('cover', '测试 封面')).sort(), [
    '测试 封面.jpg',
    '测试 封面.webp',
  ]);
  await assert.rejects(assets.processLibraryImage('cover', png, 'other.png', '测试 封面'), {
    status: 409,
  });

  await assets.processLibraryImage('cover', png, 'large.png');
  assert.deepEqual(await readFile(path.join(root, 'covers', 'large.png')), png);
  const largeOutput = await sharp(
    await readFile(path.join(root, 'covers', 'large.webp')),
  ).metadata();
  assert.equal(largeOutput.format, 'webp');
  assert.equal(largeOutput.width, 2048);
  assert.ok(largeOutput.height! <= 683);
  assert.equal(largeOutput.hasAlpha, true);

  const icon = await assets.processLibraryImage('icon', png, 'icon.png', '图标');
  assert.equal(icon.path, '/icons/notion/图标.webp');
  const iconOutput = await sharp(
    await readFile(path.join(root, 'icons', 'notion', '图标.webp')),
  ).metadata();
  assert.equal(iconOutput.width, 256);
  assert.equal(iconOutput.hasAlpha, true);

  const reused = await assets.processLibraryImage('icon', nativeWebp, 'native.webp');
  assert.equal(reused.path, reused.originalPath);
  assert.deepEqual(await readFile(path.join(root, 'icons', 'notion', 'native.webp')), nativeWebp);
  await assert.rejects(assets.processLibraryImage('cover', oversizedWebp, 'oversized.webp'), {
    status: 415,
  });
  await assert.rejects(
    assets.processLibraryImage('cover', Buffer.alloc(10 * 1024 * 1024 + 1), 'too-large.png'),
    { status: 413 },
  );
  await assets.processLibraryImage('cover', orientedJpeg, 'oriented.jpg');
  assert.deepEqual(await readFile(path.join(root, 'covers', 'oriented.jpg')), orientedJpeg);
  const orientedOutput = await sharp(
    await readFile(path.join(root, 'covers', 'oriented.webp')),
  ).metadata();
  assert.equal(orientedOutput.width, 40);
  assert.equal(orientedOutput.height, 80);

  for (const name of ['../escape', 'a/b', 'a\\b', '%2e%2e', ' bad', 'bad ', '.hidden', '']) {
    assert.throws(() => assets.validateAssetName(name), { status: 400 });
  }
  assert.equal(assets.suggestedRemoteName('https://example.org/image%20name.png'), 'image name');
  assert.equal(assets.suggestedRemoteName('https://example.org/'), null);
  assert.equal(assets.isPublicAssetAddress('127.0.0.1'), false);
  assert.equal(assets.isPublicAssetAddress('169.254.169.254'), false);
  assert.equal(assets.isPublicAssetAddress('10.0.0.1'), false);
  assert.equal(assets.isPublicAssetAddress('::1'), false);
  assert.equal(assets.isPublicAssetAddress('::ffff:127.0.0.1'), false);
  assert.equal(assets.isPublicAssetAddress('8.8.8.8'), true);
  await assert.rejects(assets.downloadRemoteImage('http://127.0.0.1/image.png'), { status: 400 });
  await assert.rejects(assets.downloadRemoteImage('file:///etc/passwd'), { status: 400 });
  await assert.rejects(assets.downloadRemoteImage('http://localhost/image.png'), { status: 400 });
  const before = await readdir(path.join(root, 'covers'));
  await assert.rejects(assets.processLibraryImage('cover', Buffer.from('<svg/>'), 'wrong.png'), {
    status: 415,
  });
  assert.deepEqual(await readdir(path.join(root, 'covers')), before);

  const race = await Promise.allSettled([
    assets.processLibraryImage('cover', jpeg, 'race.jpg', 'race'),
    assets.processLibraryImage('cover', png, 'race.png', 'race'),
  ]);
  assert.equal(race.filter((result) => result.status === 'fulfilled').length, 1);
  assert.equal(race.filter((result) => result.status === 'rejected').length, 1);
  assert.equal(
    (await readdir(path.join(root, 'covers'))).filter((name) => name.startsWith('race.')).length,
    2,
  );

  const auth = await import('../src/lib/admin-auth.js');
  const { POST: login } = await import('../src/app/api/auth/login/route.js');
  const route = await import('../src/app/api/admin/library/assets/route.js');
  process.env.ADMIN_PASSWORD_HASH = await auth.createAdminPasswordHash('test-asset-password');
  const loginResponse = await login(
    new Request(`${origin}/ai/api/auth/login`, {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'test-asset-password' }),
    }),
  );
  assert.equal(loginResponse.status, 200);
  const cookie = loginResponse.headers.get('set-cookie')!.split(';')[0]!;
  const api = `${origin}/ai/api/admin/library/assets`;
  assert.equal((await route.GET(new Request(`${api}?kind=cover&name=route`))).status, 401);
  assert.equal((await route.POST(new Request(api, { method: 'POST' }))).status, 401);
  assert.equal(
    (await route.GET(new Request(`${api}?kind=other&name=route`, { headers: { cookie } }))).status,
    400,
  );
  assert.equal(
    (
      await route.POST(
        new Request(api, { method: 'POST', headers: { cookie, origin: 'http://evil.test' } }),
      )
    ).status,
    403,
  );
  const available = await route.GET(
    new Request(`${api}?kind=cover&name=route`, { headers: { cookie } }),
  );
  assert.equal(available.status, 200);
  assert.equal((await available.json()).available, true);
  const form = new FormData();
  form.set('kind', 'cover');
  form.set('name', 'route');
  form.set('file', new File([jpeg], 'route.jpg', { type: 'image/jpeg' }));
  const upload = await route.POST(
    new Request(api, { method: 'POST', headers: { cookie, origin }, body: form }),
  );
  assert.equal(upload.status, 201);
  assert.equal((await upload.json()).path, '/covers/route.webp');
  const conflict = await route.POST(
    new Request(api, { method: 'POST', headers: { cookie, origin }, body: form }),
  );
  assert.equal(conflict.status, 409);
  const spoofed = new FormData();
  spoofed.set('kind', 'cover');
  spoofed.set('name', 'actual-format');
  spoofed.set('file', new File([png], 'pretend.jpg', { type: 'image/jpeg' }));
  const detected = await route.POST(
    new Request(api, { method: 'POST', headers: { cookie, origin }, body: spoofed }),
  );
  assert.equal(detected.status, 201);
  assert.equal((await detected.json()).originalPath, '/covers/actual-format.png');
  if (process.env.LIBRARY_ASSET_REMOTE_TEST_URL) {
    const remote = new FormData();
    remote.set('kind', 'cover');
    remote.set('name', 'remote-test');
    remote.set('url', process.env.LIBRARY_ASSET_REMOTE_TEST_URL);
    const downloaded = await route.POST(
      new Request(api, { method: 'POST', headers: { cookie, origin }, body: remote }),
    );
    assert.equal(downloaded.status, 201);
    assert.equal((await downloaded.json()).path, '/covers/remote-test.webp');
    assert.equal(
      (await sharp(await readFile(path.join(root, 'covers', 'remote-test.png'))).metadata()).format,
      'png',
    );
  }
  console.log('Library asset storage and Admin API regression passed.');
} finally {
  await rm(root, { recursive: true, force: true });
}
