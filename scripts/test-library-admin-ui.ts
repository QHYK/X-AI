import assert from 'node:assert/strict';
import { register } from 'node:module';
import { JSDOM } from 'jsdom';
import { act, createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { parseLibraryWriteInput } from '../src/lib/library-contracts.js';
import {
  audienceLines,
  filterLibraryItems,
  libraryAdminApiBase,
  libraryAssetApiBase,
  libraryResponse,
  newLibraryDraft,
  parseAudienceLines,
  writeDraft,
  type AdminLibraryItem,
} from '../src/app/(admin)/library/contents/library-ui.js';

register(
  `data:text/javascript,${encodeURIComponent(`export async function load(url,context,nextLoad){if(url.endsWith('.module.css'))return {format:'module',source:'export default new Proxy({}, {get:(_,k)=>k});',shortCircuit:true};return nextLoad(url,context);}`)}`,
  import.meta.url,
);

const initial: AdminLibraryItem = {
  ...newLibraryDraft('2024-02-29'),
  id: 53,
  title: '历史内容',
  type: '纪录片',
  platform: 'TED',
  author: null,
  link: '',
  homepage: null,
  time_cost: null,
  why_recommend: '<p><strong>原始推荐</strong></p>',
  why_recommend_format: 'legacy_html',
  score: { difficulty: null, depth: 3 },
  score_labels: { depth: '中等' },
  tags: ['中文', 'interesting'],
  languages: ['zh', 'historical'],
  audiences: ['中文\nEnglish', 'A\\B', ''],
  cover_path: null,
  icon_path: null,
  featured_order: 3,
  cover: null,
  icon: 'https://cdn.example.com/icons/notion/video-camera_blue.svg',
  created_at: '2026-11-27T00:00:00.000Z',
  updated_at: '2026-11-27T00:00:00.000Z',
};
const draft = writeDraft(initial);
assert.deepEqual(
  Object.keys(draft).sort(),
  [
    'title',
    'type',
    'platform',
    'author',
    'link',
    'homepage',
    'summary',
    'why_recommend',
    'why_recommend_format',
    'time_cost',
    'classic',
    'score',
    'score_labels',
    'added_at',
    'tags',
    'languages',
    'audiences',
    'cover_path',
    'icon_path',
    'featured_order',
  ].sort(),
);
assert.equal(draft.author, null);
assert.equal(draft.link, '');
assert.equal(draft.homepage, null);
assert.equal(draft.score.difficulty, null);
assert.ok(!('originality' in draft.score));
assert.equal(draft.why_recommend_format, 'legacy_html');
assert.deepEqual(parseAudienceLines(audienceLines(initial.audiences)), initial.audiences);
assert.deepEqual(parseAudienceLines('甲\n\n乙'), ['甲', '', '乙']);
assert.deepEqual(parseAudienceLines(''), []);
assert.equal(
  parseLibraryWriteInput({ ...draft, title: '只改标题' }, initial).why_recommend,
  initial.why_recommend,
);
assert.equal(newLibraryDraft('2026-11-28').why_recommend_format, 'markdown_html');
assert.deepEqual(
  filterLibraryItems([initial], '历史', '纪录片', 'TED').map((item) => item.id),
  [53],
);
assert.deepEqual(filterLibraryItems([initial], '其他', '', ''), []);
assert.deepEqual(filterLibraryItems([initial], '', '文章', ''), []);
assert.deepEqual(filterLibraryItems([initial], '', '', 'Book'), []);
assert.equal(libraryAdminApiBase('/ai/library/contents'), '/ai/api/admin/library/contents');
assert.equal(libraryAdminApiBase('/ai/library/contents/53'), '/ai/api/admin/library/contents');
assert.equal(libraryAdminApiBase('/ai/library/contents/new'), '/ai/api/admin/library/contents');
assert.equal(libraryAssetApiBase('/ai/library/contents/new'), '/ai/api/admin/library/assets');
await assert.rejects(
  libraryResponse(Response.json({ error: 'Featured order is already in use.' }, { status: 409 })),
  /Featured order/,
);

const { ResourceFields } = await import('../src/app/(admin)/library/contents/resource-fields.js');
const resourceHtml = renderToStaticMarkup(
  createElement(ResourceFields, {
    type: initial.type,
    coverPath: null,
    iconPath: null,
    assetBase: 'https://cdn.example.com',
    onCoverPath: () => {},
    onIconPath: () => {},
  }),
);
assert.ok(resourceHtml.includes('资源暂不可用或未设置'));
assert.ok(resourceHtml.includes('类型默认'));
assert.ok(resourceHtml.includes('video-camera_blue.svg'));
assert.ok(resourceHtml.includes('<img'));
assert.ok(!resourceHtml.includes('<script'));
const noCdnHtml = renderToStaticMarkup(
  createElement(ResourceFields, {
    type: initial.type,
    coverPath: null,
    iconPath: null,
    assetBase: null,
    onCoverPath: () => {},
    onIconPath: () => {},
  }),
);
assert.ok(noCdnHtml.includes('资源暂不可用或未设置'));

const dom = new JSDOM('<div id="root"></div>', {
  url: 'http://localhost:3000/ai/library/contents',
});
Object.assign(globalThis, {
  window: dom.window,
  self: dom.window,
  document: dom.window.document,
  HTMLElement: dom.window.HTMLElement,
  HTMLInputElement: dom.window.HTMLInputElement,
  HTMLSelectElement: dom.window.HTMLSelectElement,
  IS_REACT_ACT_ENVIRONMENT: true,
});
let failRead = false;
let failDelete = false;
let failSave = false;
const calls: string[] = [];
const writes: Record<string, unknown>[] = [];
globalThis.fetch = async (url, options) => {
  const method = options?.method ?? 'GET';
  calls.push(`${method} ${String(url)}`);
  if (method === 'PUT' || method === 'POST') {
    const body = JSON.parse(String(options?.body)) as Record<string, unknown>;
    writes.push(body);
    return failSave
      ? Response.json({ error: 'Featured order is already in use.' }, { status: 409 })
      : Response.json({ item: { ...initial, ...body } }, { status: method === 'POST' ? 201 : 200 });
  }
  if (method === 'DELETE')
    return failDelete
      ? Response.json({ error: 'Delete failed' }, { status: 503 })
      : Response.json({ ok: true });
  return failRead
    ? Response.json({ error: 'Read failed' }, { status: 503 })
    : Response.json({ items: [initial, { ...initial, id: 54, tags: ['fromLibrary'] }], total: 2 });
};
dom.window.confirm = () => false;
const { createRoot } = await import('react-dom/client');
const { ContentManager } = await import('../src/app/(admin)/library/contents/content-manager.js');
const root = createRoot(document.getElementById('root')!);
await act(async () =>
  root.render(createElement(ContentManager, { initialItems: [initial], initialError: null })),
);
assert.ok(document.body.textContent?.includes('历史内容'));
assert.ok(document.body.textContent?.includes('首页精选'));
assert.ok(document.body.textContent?.includes('缺失封面'));
const deleteButton = [...document.querySelectorAll('button')].find(
  (button) => button.textContent === '删除',
)!;
await act(async () => deleteButton.click());
assert.equal(calls.length, 0, 'Deletion requires confirmation.');
failDelete = true;
dom.window.confirm = () => true;
await act(async () => deleteButton.click());
assert.ok(document.querySelector('[role="alert"]')?.textContent?.includes('Delete failed'));
assert.ok(document.body.textContent?.includes('历史内容'));
failRead = true;
const reload = [...document.querySelectorAll('button')].find(
  (button) => button.textContent === '刷新列表',
)!;
await act(async () => reload.click());
assert.ok(document.querySelector('[role="alert"]')?.textContent?.includes('Read failed'));
await act(async () => root.unmount());
failRead = false;

const { AppRouterContext } =
  await import('next/dist/shared/lib/app-router-context.shared-runtime.js');
const { LibraryContentForm } = await import('../src/app/(admin)/library/contents/content-form.js');
dom.reconfigure({ url: 'http://localhost:3000/ai/library/contents/53' });
const formRoot = createRoot(document.getElementById('root')!);
const router = {
  replace: () => {},
  refresh: () => {},
  push: () => {},
  prefetch: () => Promise.resolve(),
  back: () => {},
  forward: () => {},
};
await act(async () =>
  formRoot.render(
    createElement(
      AppRouterContext.Provider,
      { value: router as never },
      createElement(LibraryContentForm, {
        initialItem: initial,
        assetBase: 'https://cdn.example.com',
      }),
    ),
  ),
);
assert.ok(document.body.textContent?.includes('历史 HTML 保持原文'));
assert.deepEqual(
  [...document.querySelectorAll('.basicMetaGrid > *')].map((field) =>
    field.textContent?.trim().split('设为 NULL')[0],
  ),
  ['类型', '平台', '加入日期', '时间成本 NULL'],
);
assert.deepEqual(
  [...document.querySelectorAll('.scoreGrid label')].map((label) => label.querySelector('span')?.textContent),
  ['难度', '深度', '专业度', '原创性', '制作成本'],
);
assert.equal(document.querySelectorAll('.multiSelectGrid > div').length, 2);
assert.ok(document.body.textContent?.includes('中文 (zh)'));
assert.ok(document.body.textContent?.includes('historical'));
assert.ok(document.body.textContent?.includes('interesting'));
const languageSearch = document.querySelector<HTMLInputElement>('#library-languages')!;
await act(async () => languageSearch.focus());
assert.ok(document.body.textContent?.includes('English (en)'));
assert.ok(!document.body.textContent?.includes('创建“'));
const tagSearch = document.querySelector<HTMLInputElement>('#library-tags')!;
await act(async () => tagSearch.focus());
assert.ok(document.body.textContent?.includes('fromLibrary'));
await act(async () => {
  Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(
    tagSearch,
    '新标签',
  );
  tagSearch.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
});
assert.ok(document.body.textContent?.includes('创建“新标签”'));
const createTag = [...document.querySelectorAll('button')].find(
  (button) => button.textContent === '创建“新标签”',
)!;
await act(async () => createTag.click());
assert.ok(document.body.textContent?.includes('新标签'));
assert.ok(!document.body.textContent?.includes('源码编辑'));
const titleLabel = [...document.querySelectorAll('label')].find((label) =>
  label.textContent?.includes('标题 *'),
);
assert.ok(titleLabel);
const titleInput = titleLabel.querySelector('input');
assert.ok(titleInput);
await act(async () => {
  Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(
    titleInput,
    '修改标题',
  );
  titleInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
});
failSave = true;
await act(async () =>
  document
    .querySelector('form')!
    .dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true })),
);
assert.ok(document.querySelector('[role="alert"]')?.textContent?.includes('Featured order'));
assert.equal(titleInput.value, '修改标题');
assert.equal(writes.at(-1)?.why_recommend, initial.why_recommend);
assert.equal(writes.at(-1)?.why_recommend_format, 'legacy_html');
assert.equal(writes.at(-1)?.author, null);
assert.deepEqual(writes.at(-1)?.score, initial.score);
assert.deepEqual(writes.at(-1)?.languages, initial.languages);
assert.deepEqual(writes.at(-1)?.audiences, initial.audiences);
assert.deepEqual(writes.at(-1)?.tags, [...initial.tags, '新标签']);
failSave = false;
await act(async () =>
  document
    .querySelector('form')!
    .dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true })),
);
assert.ok(document.querySelector('[role="status"]')?.textContent?.includes('已保存'));
const convert = [...document.querySelectorAll('button')].find(
  (button) => button.textContent === '转换为 Markdown+HTML 并预览',
)!;
await act(async () => convert.click());
assert.ok(document.body.textContent?.includes('新格式草稿预览'));
assert.ok(document.body.textContent?.includes('原始格式安全预览'));
const confirmConvert = [...document.querySelectorAll('button')].find(
  (button) => button.textContent === '确认使用新格式草稿',
)!;
await act(async () => confirmConvert.click());
assert.ok(document.querySelector('[aria-label="推荐理由预览"]'));
await act(async () => formRoot.unmount());

dom.reconfigure({ url: 'http://localhost:3000/ai/library/contents/new' });
const newRoot = createRoot(document.getElementById('root')!);
await act(async () =>
  newRoot.render(
    createElement(
      AppRouterContext.Provider,
      { value: router as never },
      createElement(LibraryContentForm, { assetBase: 'https://cdn.example.com' }),
    ),
  ),
);
const newTitleLabel = [...document.querySelectorAll('label')].find((label) =>
  label.textContent?.includes('标题 *'),
);
assert.ok(newTitleLabel);
const newTitle = newTitleLabel.querySelector('input');
assert.ok(newTitle);
await act(async () => {
  Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(
    newTitle,
    '新增作品',
  );
  newTitle.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
});
await act(async () =>
  document
    .querySelector('form')!
    .dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true })),
);
assert.equal(calls.at(-1), 'POST /ai/api/admin/library/contents');
assert.equal(writes.at(-1)?.why_recommend_format, 'markdown_html');
assert.equal(writes.at(-1)?.cover_path, null);
assert.deepEqual(writes.at(-1)?.languages, ['zh']);
await act(async () => newRoot.unmount());

const noCdnRoot = createRoot(document.getElementById('root')!);
await act(async () =>
  noCdnRoot.render(
    createElement(
      AppRouterContext.Provider,
      { value: router as never },
      createElement(LibraryContentForm, { initialItem: initial, assetBase: null }),
    ),
  ),
);
assert.ok(document.body.textContent?.includes('资源基础地址未配置'));
assert.ok(document.body.textContent?.includes('资源暂不可用或未设置'));
await act(async () => noCdnRoot.unmount());

console.log('Library Admin UI draft, filters, resources, conflict and failure states passed.');
