import {
  isInsideLibraryRawHtml,
  isSafeLibraryLink,
  parseLibraryRichText,
  readAllowedLibraryStyle,
  richTextFontSize,
  validateLibraryRichText,
  validateLibraryStyle,
  type RichTextNode,
} from './library-format.js';

export type MarkdownEdit =
  | { kind: 'bold' | 'italic' | 'strike' | 'quote' | 'ordered' | 'unordered' }
  | { kind: 'heading'; level: number }
  | { kind: 'link'; href: string }
  | { kind: 'textColor' | 'backgroundColor'; color: string }
  | { kind: 'fontSize'; size: number }
  | { kind: 'clearBackground' };

export type MarkdownEditResult =
  { value: string; selectionStart: number; selectionEnd: number } | { error: string };

function wrap(
  source: string,
  start: number,
  end: number,
  left: string,
  right: string,
  placeholder: string,
): MarkdownEditResult {
  const body = source.slice(start, end) || placeholder;
  const replacement = `${left}${body}${right}`;
  return {
    value: source.slice(0, start) + replacement + source.slice(end),
    selectionStart: start + left.length,
    selectionEnd: start + left.length + body.length,
  };
}

function prefixLines(
  source: string,
  start: number,
  end: number,
  prefix: string,
): MarkdownEditResult {
  const from = start === 0 ? 0 : source.lastIndexOf('\n', start - 1) + 1;
  const next = source.indexOf('\n', end);
  const to = next < 0 ? source.length : next;
  const replacement = source
    .slice(from, to)
    .split('\n')
    .map((line) => prefix + line)
    .join('\n');
  return {
    value: source.slice(0, from) + replacement + source.slice(to),
    selectionStart: from + prefix.length,
    selectionEnd: from + replacement.length,
  };
}

function highlightAroundSelection(
  node: RichTextNode,
  start: number,
  end: number,
): { from: number; to: number } | null {
  const child = node.children?.length === 1 ? node.children[0] : null;
  if (
    node.tagName === 'span' &&
    child?.type === 'text' &&
    child.position?.start?.offset === start &&
    child.position?.end?.offset === end &&
    node.position?.start?.offset !== undefined &&
    node.position.end?.offset !== undefined
  ) {
    return { from: node.position.start.offset, to: node.position.end.offset };
  }
  for (const nested of node.children ?? []) {
    const found = highlightAroundSelection(nested, start, end);
    if (found) return found;
  }
  return null;
}

export function applyMarkdownEdit(
  source: string,
  start: number,
  end: number,
  edit: MarkdownEdit,
): MarkdownEditResult {
  if (start < 0 || end < start || end > source.length) return { error: 'Invalid selection.' };
  const markdownAction = [
    'bold',
    'italic',
    'strike',
    'quote',
    'ordered',
    'unordered',
    'heading',
    'link',
  ].includes(edit.kind);
  if (markdownAction && isInsideLibraryRawHtml(source, start, end)) {
    return {
      error:
        'Markdown tools cannot format text inside an HTML block; edit its allowed HTML instead.',
    };
  }

  let result: MarkdownEditResult;
  switch (edit.kind) {
    case 'bold':
      result = wrap(source, start, end, '**', '**', '加粗文字');
      break;
    case 'italic':
      result = wrap(source, start, end, '*', '*', '斜体文字');
      break;
    case 'strike':
      result = wrap(source, start, end, '~~', '~~', '删除线文字');
      break;
    case 'quote':
      result = prefixLines(source, start, end, '> ');
      break;
    case 'ordered':
      result = prefixLines(source, start, end, '1. ');
      break;
    case 'unordered':
      result = prefixLines(source, start, end, '- ');
      break;
    case 'heading':
      if (!Number.isInteger(edit.level) || edit.level < 1 || edit.level > 6)
        return { error: 'Heading level must be 1–6.' };
      result = prefixLines(source, start, end, `${'#'.repeat(edit.level)} `);
      break;
    case 'link':
      if (
        !isSafeLibraryLink(edit.href) ||
        [...edit.href].some((char) => char <= ' ' || char === '<' || char === '>')
      )
        return { error: 'Enter a safe HTTP(S) or site-relative URL.' };
      result = wrap(source, start, end, '[', `](<${edit.href}>)`, '链接文字');
      break;
    case 'textColor':
    case 'backgroundColor': {
      const property = edit.kind === 'textColor' ? 'color' : 'background-color';
      if (validateLibraryStyle(`${property}: ${edit.color}`, 'span').length)
        return { error: 'Color is outside the allowed palette.' };
      result = wrap(
        source,
        start,
        end,
        `<span style="${property}: ${edit.color}">`,
        '</span>',
        '文字',
      );
      break;
    }
    case 'fontSize':
      if (
        !Number.isInteger(edit.size) ||
        edit.size < richTextFontSize.min ||
        edit.size > richTextFontSize.max
      )
        return { error: 'Font size must be 10–48px.' };
      result = wrap(
        source,
        start,
        end,
        `<span style="font-size: ${edit.size}px">`,
        '</span>',
        '文字',
      );
      break;
    case 'clearBackground': {
      const surrounding = highlightAroundSelection(
        parseLibraryRichText(source, 'markdown_html'),
        start,
        end,
      );
      const from = surrounding?.from ?? start;
      const to = surrounding?.to ?? end;
      const selected = source.slice(from, to);
      const tree = parseLibraryRichText(selected, 'legacy_html');
      const span = tree.children?.length === 1 ? tree.children[0] : null;
      const style = span?.properties?.style;
      const allowed = typeof style === 'string' ? readAllowedLibraryStyle(style, 'span') : {};
      if (
        span?.tagName !== 'span' ||
        typeof style !== 'string' ||
        validateLibraryStyle(style, 'span').length ||
        Object.keys(span.properties ?? {}).length !== 1 ||
        Object.keys(allowed).length !== 1 ||
        !allowed.backgroundColor ||
        !selected.startsWith('<span style="') ||
        !selected.endsWith('</span>')
      ) {
        return {
          error: 'Select all highlighted text or the complete background-color span source.',
        };
      }
      const openingEnd = selected.indexOf('>');
      const inner = selected.slice(openingEnd + 1, -'</span>'.length);
      result = {
        value: source.slice(0, from) + inner + source.slice(to),
        selectionStart: from,
        selectionEnd: from + inner.length,
      };
      break;
    }
  }
  if ('error' in result) return result;
  const issues = validateLibraryRichText(result.value, 'markdown_html');
  return issues.length ? { error: issues.join(' ') } : result;
}
