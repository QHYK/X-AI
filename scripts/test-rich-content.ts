import assert from 'node:assert/strict';
import { register } from 'node:module';
import { JSDOM } from 'jsdom';
import { act, createElement, useState } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { parseLibraryWriteInput } from '../src/lib/library-contracts.js';
import { applyMarkdownEdit } from '../src/lib/markdown-editor-actions.js';
import {
  prepareLegacyRichTextConversion,
  richTextPalette,
  sanitizeLibraryRichText,
  validateLibraryRichText,
} from '../src/lib/library-format.js';

register(
  `data:text/javascript,${encodeURIComponent(`export async function load(url,context,nextLoad){if(url.endsWith('.module.css'))return {format:'module',source:'export default new Proxy({}, {get:(_,k)=>k});',shortCircuit:true};return nextLoad(url,context);}`)}`,
  import.meta.url,
);
const { RichContentRenderer } = await import('../src/components/rich-content-renderer.js');
const { MarkdownEditor } = await import('../src/app/(admin)/components/markdown-editor.js');
const { LegacyRichTextConverter } =
  await import('../src/app/(admin)/components/legacy-rich-text-converter.js');
const render = (source: string, format: 'legacy_html' | 'markdown_html', showIssues = false) =>
  renderToStaticMarkup(createElement(RichContentRenderer, { source, format, showIssues }));

const mixed =
  '# 中文标题\n\n**Strong** *Italic* ~~Gone~~\n\n- 第一条\n- Second\n\n> 引用\n\n<span style="color:#d44c47;background-color:#fbf3db;font-size:16px">高亮</span> [外链](https://example.com/a)';
assert.deepEqual(validateLibraryRichText(mixed, 'markdown_html'), []);
const mixedHtml = render(mixed, 'markdown_html');
for (const expected of [
  '<h2>',
  '<strong>Strong</strong>',
  '<em>Italic</em>',
  '<del>Gone</del>',
  '<ul>',
  '<blockquote>',
  'color:#d44c47',
  'background-color:#fbf3db',
  'font-size:16px',
  'target="_blank"',
  'rel="noopener noreferrer"',
]) {
  assert.ok(mixedHtml.includes(expected), expected);
}
assert.ok(!mixedHtml.includes('<h1>'));
assert.ok(!mixedHtml.includes('class="language-'));
assert.ok(
  render('```html\n<script>x</script>\n```', 'markdown_html').includes(
    '&lt;script&gt;x&lt;/script&gt;',
  ),
);
assert.ok(render('- [x] done', 'markdown_html').includes('[x] done'));

const legacy =
  '<blockquote style="border-left:3px solid #d7d4c8;margin:8px 0;padding-left:12px;color:#55584f"><strong>加粗</strong> <span style="font-size:16px;color:#d44c47">红色</span> <span style="background-color:#fbf3db">黄色</span></blockquote>';
assert.deepEqual(validateLibraryRichText(legacy, 'legacy_html'), []);
const legacyHtml = render(legacy, 'legacy_html');
for (const expected of [
  'border-left:3px solid #d7d4c8',
  'margin:8px 0',
  'padding-left:12px',
  'color:#55584f',
  'font-size:16px',
  'background-color:#fbf3db',
]) {
  assert.ok(legacyHtml.includes(expected), expected);
}
assert.ok(render('第一行\n第二行', 'legacy_html').includes('第一行\n第二行'));
assert.ok(render('Tom &amp; Jerry', 'legacy_html').includes('Tom &amp; Jerry'));

for (const unsafe of [
  '<script>alert(1)</script><p>safe</p>',
  '<span onclick="alert(1)">x</span>',
  '<span style="color:#fff;position:absolute">x</span>',
  '<a href="javascript:alert(1)">danger</a>',
  '<svg><a href="https://example.com">danger</a></svg>',
  '<span style="background-color:url(https://example.com)">x</span>',
]) {
  assert.ok(validateLibraryRichText(unsafe, 'legacy_html').length, unsafe);
  const html = render(unsafe, 'legacy_html', true);
  assert.ok(
    !html.includes('<script') &&
      !html.includes('<svg') &&
      !html.includes('onclick=') &&
      !html.includes('position:absolute') &&
      !html.includes('javascript:') &&
      !html.includes('url('),
    unsafe,
  );
}
assert.ok(render('<a href="javascript:alert(1)">danger</a>', 'legacy_html').includes('danger'));
assert.ok(!render('<a href="javascript:alert(1)">danger</a>', 'legacy_html').includes('<a'));
assert.ok(
  sanitizeLibraryRichText('<span style="color:#d44c47;position:absolute">x</span>', 'legacy_html')
    .issues.length,
);
assert.ok(
  render('<span style="color:#d44c47;position:absolute">x</span>', 'legacy_html').includes(
    'color:#d44c47',
  ),
);

const validConversion = prepareLegacyRichTextConversion('<p><strong>你好</strong></p>');
assert.equal(validConversion.source, '<p><strong>你好</strong></p>');
assert.deepEqual(validConversion.issues, []);
assert.equal(prepareLegacyRichTextConversion('<p>一\n二</p>').source, null);
assert.equal(prepareLegacyRichTextConversion('<script>x</script>').source, null);
assert.equal(prepareLegacyRichTextConversion('**literal**').source, null);

function edit(
  source: string,
  start: number,
  end: number,
  operation: Parameters<typeof applyMarkdownEdit>[3],
): string {
  const result = applyMarkdownEdit(source, start, end, operation);
  assert.ok(!('error' in result), JSON.stringify(result));
  if ('error' in result) throw new Error(String(result.error));
  assert.deepEqual(validateLibraryRichText(result.value, 'markdown_html'), []);
  return result.value;
}
assert.equal(edit('你好', 0, 2, { kind: 'bold' }), '**你好**');
assert.equal(edit('Hello', 0, 5, { kind: 'italic' }), '*Hello*');
assert.equal(edit('gone', 0, 4, { kind: 'strike' }), '~~gone~~');
assert.equal(edit('标题', 0, 2, { kind: 'heading', level: 1 }), '# 标题');
assert.equal(edit('引用', 0, 2, { kind: 'quote' }), '> 引用');
assert.equal(edit('一\n二', 0, 3, { kind: 'unordered' }), '- 一\n- 二');
assert.equal(edit('一', 0, 1, { kind: 'ordered' }), '1. 一');
assert.equal(
  edit('链接', 0, 2, { kind: 'link', href: 'https://example.com/a' }),
  '[链接](<https://example.com/a>)',
);
assert.equal(
  edit('高亮', 0, 2, { kind: 'backgroundColor', color: richTextPalette[4].background! }),
  '<span style="background-color: #fbf3db">高亮</span>',
);
assert.equal(
  edit('红', 0, 1, { kind: 'textColor', color: richTextPalette[9].text }),
  '<span style="color: #d44c47">红</span>',
);
assert.equal(
  edit('大', 0, 1, { kind: 'fontSize', size: 48 }),
  '<span style="font-size: 48px">大</span>',
);
const highlighted = '<span style="background-color: #fbf3db">高亮</span>';
assert.equal(edit(highlighted, 0, highlighted.length, { kind: 'clearBackground' }), '高亮');
assert.equal(
  edit(highlighted, highlighted.indexOf('>') + 1, highlighted.indexOf('</span>'), {
    kind: 'clearBackground',
  }),
  '高亮',
);
assert.ok('error' in applyMarkdownEdit('<div>hello</div>', 5, 10, { kind: 'bold' }));
assert.ok('error' in applyMarkdownEdit('x', 0, 1, { kind: 'link', href: 'javascript:alert(1)' }));
assert.ok('error' in applyMarkdownEdit('x', 0, 1, { kind: 'fontSize', size: 49 }));

const baseInput = {
  title: 'x',
  type: '文章',
  platform: 'Website',
  author: null,
  link: null,
  homepage: null,
  summary: '',
  why_recommend: edit('文字', 0, 2, { kind: 'textColor', color: '#d44c47' }),
  why_recommend_format: 'markdown_html',
  time_cost: null,
  classic: false,
  score: {},
  score_labels: {},
  added_at: '2026-11-27',
  tags: [],
  languages: ['zh'],
  audiences: [],
  cover_path: null,
  icon_path: null,
  featured_order: null,
};
assert.equal(parseLibraryWriteInput(baseInput).why_recommend, baseInput.why_recommend);
assert.throws(() => parseLibraryWriteInput({ ...baseInput, why_recommend: '<script>x</script>' }));

const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost:3000/' });
Object.assign(globalThis, {
  window: dom.window,
  document: dom.window.document,
  HTMLElement: dom.window.HTMLElement,
  HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
  IS_REACT_ACT_ENVIRONMENT: true,
});
const { createRoot } = await import('react-dom/client');
const root = createRoot(document.getElementById('root')!);
function Harness() {
  const [value, setValue] = useState('你好');
  return createElement(MarkdownEditor, { value, onChange: setValue, label: '正文' });
}
await act(async () => root.render(createElement(Harness)));
const textarea = document.querySelector('textarea')!;
await act(async () => {
  textarea.focus();
  textarea.setSelectionRange(0, 2);
  textarea.dispatchEvent(new dom.window.Event('select', { bubbles: true }));
  document.querySelector<HTMLButtonElement>('button[title="加粗"]')!.click();
});
assert.equal(textarea.value, '**你好**');
assert.equal(document.activeElement, textarea);
assert.deepEqual([textarea.selectionStart, textarea.selectionEnd], [2, 4]);
await act(async () =>
  [...document.querySelectorAll<HTMLButtonElement>('button')]
    .find((button) => button.textContent === '撤销')!
    .click(),
);
assert.equal(textarea.value, '你好');
await act(async () =>
  [...document.querySelectorAll<HTMLButtonElement>('button')]
    .find((button) => button.textContent === '重做')!
    .click(),
);
assert.equal(textarea.value, '**你好**');
await act(async () =>
  [...document.querySelectorAll<HTMLButtonElement>('button')]
    .find((button) => button.textContent === '撤销')!
    .click(),
);
const boldButton = document.querySelector<HTMLButtonElement>('button[title="加粗"]')!;
await act(async () => {
  textarea.setSelectionRange(0, 2);
  boldButton.dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true }));
  boldButton.focus();
  boldButton.click();
});
assert.equal(textarea.value, '**你好**');
assert.equal(document.activeElement, textarea);
await act(async () =>
  [...document.querySelectorAll<HTMLButtonElement>('button')]
    .find((button) => button.textContent === '预览')!
    .click(),
);
assert.equal(document.querySelector('[data-view]')?.getAttribute('data-view'), 'preview');

let confirmed: string | null = null;
await act(async () =>
  root.render(
    createElement(LegacyRichTextConverter, {
      source: '<p>你好</p>',
      onUseDraft: (source: string) => {
        confirmed = source;
      },
    }),
  ),
);
await act(async () => document.querySelector<HTMLButtonElement>('button')!.click());
assert.ok(document.body.textContent?.includes('原始格式安全预览'));
assert.ok(document.body.textContent?.includes('新格式草稿预览'));
await act(async () =>
  [...document.querySelectorAll<HTMLButtonElement>('button')]
    .find((button) => button.textContent?.includes('确认使用'))!
    .click(),
);
assert.equal(confirmed, '<p>你好</p>');
await act(async () => root.unmount());

console.log(
  'Rich content policy, renderer, editor actions, and explicit legacy conversion passed.',
);
