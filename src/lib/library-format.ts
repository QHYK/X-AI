import * as css from 'css-tree';
import rehypeParse from 'rehype-parse';
import rehypeRaw from 'rehype-raw';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import remarkRehype from 'remark-rehype';
import { unified } from 'unified';

export type LibraryRichTextFormat = 'legacy_html' | 'markdown_html';

/** The old Manage palette; editor choices are a subset of the CSS policy below. */
export const richTextPalette = [
  { name: '默认', text: '#37352f', background: null },
  { name: '灰', text: '#787774', background: '#f1f1ef' },
  { name: '棕', text: '#9f6b53', background: '#f4eeee' },
  { name: '橙', text: '#d9730d', background: '#faebdd' },
  { name: '黄', text: '#cb912f', background: '#fbf3db' },
  { name: '绿', text: '#448361', background: '#edf3ec' },
  { name: '蓝', text: '#337ea9', background: '#e7f3f8' },
  { name: '紫', text: '#9065b0', background: '#f6f3f9' },
  { name: '粉', text: '#c14c8a', background: '#faf1f5' },
  { name: '红', text: '#d44c47', background: '#fdebec' },
] as const;
export const richTextFontSize = { min: 10, max: 48, presets: [16, 18, 22] } as const;

/** One policy for API validation and the later preview/reader renderers. */
export const libraryHtmlPolicy = {
  tags: new Set([
    'p',
    'br',
    'strong',
    'b',
    'em',
    'i',
    'del',
    's',
    'u',
    'span',
    'div',
    'blockquote',
    'h1',
    'h2',
    'h3',
    'h4',
    'h5',
    'h6',
    'ul',
    'ol',
    'li',
    'a',
    'code',
    'pre',
    'hr',
    'table',
    'thead',
    'tbody',
    'tr',
    'th',
    'td',
  ]),
  styledTags: new Set(['span', 'blockquote', 'div', 'p']),
  attributes: {
    a: new Set(['href', 'title']),
    ol: new Set(['start']),
    th: new Set(['align']),
    td: new Set(['align']),
  } as Record<string, Set<string>>,
} as const;

export type RichTextNode = {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: RichTextNode[];
  position?: { start?: { offset?: number }; end?: { offset?: number } };
};
type Node = RichTextNode;

export type SafeRichTextNode = {
  type: 'root' | 'text' | 'element';
  tagName?: string;
  value?: string;
  properties?: Record<string, string | number | Record<string, string>>;
  children?: SafeRichTextNode[];
};

function markTaskLists(node: Node): void {
  if (
    node.type === 'listItem' &&
    typeof (node as Node & { checked?: unknown }).checked === 'boolean'
  ) {
    const checked = (node as Node & { checked: boolean }).checked;
    const paragraph = node.children?.find((child) => child.type === 'paragraph');
    if (paragraph) {
      paragraph.children ??= [];
      paragraph.children.unshift({ type: 'text', value: checked ? '[x] ' : '[ ] ' } as Node);
    }
    (node as Node & { checked: null }).checked = null;
  }
  node.children?.forEach(markTaskLists);
}

const markdownParser = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(() => (tree) => markTaskLists(tree as Node))
  .use(remarkRehype, { allowDangerousHtml: true })
  .use(rehypeRaw);
const htmlParser = unified().use(rehypeParse, { fragment: true });
const htmlDocumentParser = unified().use(rehypeParse);

/** Returns an untrusted AST. Call validateLibraryRichText before any rendering. */
export function parseLibraryRichText(source: string, format: LibraryRichTextFormat): Node {
  if (format === 'markdown_html') {
    return markdownParser.runSync(markdownParser.parse(source)) as Node;
  }
  if (format === 'legacy_html') return htmlParser.runSync(htmlParser.parse(source)) as Node;
  throw new Error('Unknown rich text format.');
}

export function isInsideLibraryRawHtml(source: string, start: number, end: number): boolean {
  const visit = (node: Node): boolean => {
    const from = node.position?.start?.offset;
    const to = node.position?.end?.offset;
    if (
      node.type === 'html' &&
      from !== undefined &&
      to !== undefined &&
      start >= from &&
      end <= to
    ) {
      return true;
    }
    return Boolean(node.children?.some(visit));
  };
  return visit(markdownParser.parse(source) as Node);
}

function hasControl(value: string): boolean {
  return [...value].some((char) => {
    const code = char.codePointAt(0)!;
    return code < 32 || code === 127;
  });
}

export function isSafeLibraryLink(value: string): boolean {
  if (!value || hasControl(value) || value.trim() !== value || value.includes('\\')) return false;
  if (value.startsWith('/')) return !value.startsWith('//');
  try {
    const url = new URL(value);
    return (
      ['http:', 'https:'].includes(url.protocol) &&
      Boolean(url.hostname) &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
}

type CssNode = { type: string; [key: string]: unknown };
function nodes(value: unknown): CssNode[] {
  return Array.isArray(value) ? (value as CssNode[]) : [];
}
function integer(value: unknown, min: number, max: number): boolean {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    [...value].every((char) => char >= '0' && char <= '9') &&
    Number(value) >= min &&
    Number(value) <= max
  );
}
function color(value: CssNode): boolean {
  if (value.type === 'Hash') {
    const hash = value.value;
    return (
      typeof hash === 'string' &&
      [3, 6].includes(hash.length) &&
      [...hash.toLowerCase()].every((char) => '0123456789abcdef'.includes(char))
    );
  }
  if (value.type !== 'Function' || String(value.name).toLowerCase() !== 'rgb') return false;
  const parts = nodes(value.children);
  if (parts.length === 3) {
    return parts.every((part) => part.type === 'Number' && integer(part.value, 0, 255));
  }
  return (
    parts.length === 5 &&
    [0, 2, 4].every(
      (index) => parts[index].type === 'Number' && integer(parts[index].value, 0, 255),
    ) &&
    [1, 3].every((index) => parts[index].type === 'Operator' && parts[index].value === ',')
  );
}
function px(value: CssNode, min: number, max: number, zeroUnitless = false): boolean {
  if (zeroUnitless && value.type === 'Number') return value.value === '0';
  return (
    value.type === 'Dimension' &&
    String(value.unit).toLowerCase() === 'px' &&
    integer(value.value, min, max)
  );
}
function validStyleValue(property: string, values: CssNode[]): boolean {
  if (property === 'color' || property === 'background-color') {
    return (
      values.length === 1 &&
      (color(values[0]) ||
        (property === 'background-color' &&
          values[0].type === 'Identifier' &&
          String(values[0].name).toLowerCase() === 'transparent'))
    );
  }
  if (property === 'font-size') return values.length === 1 && px(values[0], 10, 48);
  if (property === 'padding-left') return values.length === 1 && px(values[0], 0, 48, true);
  if (property === 'margin') {
    return (
      values.length >= 1 && values.length <= 2 && values.every((value) => px(value, 0, 48, true))
    );
  }
  if (property === 'border-left') {
    return (
      values.length === 3 &&
      px(values[0], 0, 8, true) &&
      values[1].type === 'Identifier' &&
      String(values[1].name).toLowerCase() === 'solid' &&
      color(values[2])
    );
  }
  return false;
}

const reactStyleName: Record<string, string> = {
  color: 'color',
  'background-color': 'backgroundColor',
  'font-size': 'fontSize',
  'border-left': 'borderLeft',
  margin: 'margin',
  'padding-left': 'paddingLeft',
};

function inspectLibraryStyle(
  style: string,
  tag: string,
): {
  values: Record<string, string>;
  issues: string[];
} {
  const issues: string[] = [];
  const values: Record<string, string> = {};
  let parseError = false;
  let comment = false;
  let ast: css.CssNode;
  try {
    ast = css.parse(style, {
      context: 'declarationList',
      onParseError: () => {
        parseError = true;
      },
      onComment: () => {
        comment = true;
      },
    });
  } catch {
    return { values, issues: ['style has invalid CSS.'] };
  }
  const declarations = nodes((css.toPlainObject(ast) as CssNode).children);
  if (parseError || comment || declarations.length === 0) issues.push('style has invalid CSS.');
  for (const declaration of declarations) {
    if (declaration.type !== 'Declaration' || declaration.important) {
      issues.push('style contains unsupported CSS.');
      continue;
    }
    const property = String(declaration.property).toLowerCase();
    if (
      !['color', 'background-color', 'font-size'].includes(property) &&
      !(tag === 'blockquote' && ['border-left', 'margin', 'padding-left'].includes(property))
    ) {
      issues.push(`style.${property} is not allowed.`);
      continue;
    }
    const value = declaration.value as CssNode;
    if (value?.type !== 'Value' || !validStyleValue(property, nodes(value.children))) {
      issues.push(`style.${property} is invalid.`);
      continue;
    }
    if (
      property === 'background-color' &&
      nodes(value.children)[0]?.type === 'Identifier' &&
      String(nodes(value.children)[0].name).toLowerCase() === 'transparent'
    ) {
      delete values.backgroundColor;
      continue;
    }
    values[reactStyleName[property]] = css.generate(
      css.fromPlainObject(value as unknown as Parameters<typeof css.fromPlainObject>[0]),
    );
  }
  return { values, issues: [...new Set(issues)] };
}

export function validateLibraryStyle(style: string, tag: string): string[] {
  return inspectLibraryStyle(style, tag).issues;
}

export function readAllowedLibraryStyle(style: string, tag: string): Record<string, string> {
  return inspectLibraryStyle(style, tag).values;
}

export function validateLibraryRichText(source: string, format: LibraryRichTextFormat): string[] {
  const issues: string[] = [];
  // Fragment parsing can drop explicit document wrappers such as <html> and <body>.
  // Inspect source HTML nodes in document mode before the final fragment AST.
  const rawHtml: string[] = [];
  try {
    if (format === 'legacy_html') rawHtml.push(source);
    else {
      const visitMarkdown = (node: Node) => {
        if (node.type === 'html' && typeof node.value === 'string') rawHtml.push(node.value);
        node.children?.forEach(visitMarkdown);
      };
      visitMarkdown(markdownParser.parse(source) as Node);
    }
    for (const fragment of rawHtml) {
      const document = htmlDocumentParser.runSync(htmlDocumentParser.parse(fragment)) as Node;
      const visitExplicit = (node: Node) => {
        if (
          node.position?.start?.offset !== undefined &&
          ((node.type === 'element' && !libraryHtmlPolicy.tags.has(node.tagName ?? '')) ||
            (node.type !== 'element' && node.type !== 'text' && node.type !== 'root'))
        ) {
          issues.push(
            `why_recommend contains unsupported ${node.tagName ? `<${node.tagName}>` : node.type}.`,
          );
        }
        node.children?.forEach(visitExplicit);
      };
      visitExplicit(document);
    }
  } catch {
    return ['why_recommend could not be parsed.'];
  }
  let tree: Node;
  try {
    tree = parseLibraryRichText(source, format);
  } catch {
    return ['why_recommend could not be parsed.'];
  }
  const visit = (node: Node) => {
    if (node.type === 'text') return;
    if (node.type !== 'root' && node.type !== 'element') {
      issues.push(`why_recommend contains unsupported ${node.type}.`);
      return;
    }
    if (node.type === 'element') {
      const tag = node.tagName ?? '';
      if (!libraryHtmlPolicy.tags.has(tag)) {
        issues.push(`why_recommend contains unsupported <${tag}>.`);
        return;
      }
      for (const [name, value] of Object.entries(node.properties ?? {})) {
        if (
          name === 'style' &&
          libraryHtmlPolicy.styledTags.has(tag) &&
          typeof value === 'string'
        ) {
          issues.push(...validateLibraryStyle(value, tag));
        } else if (
          name === 'className' &&
          tag === 'code' &&
          format === 'markdown_html' &&
          node.position?.start?.offset !== undefined &&
          source[node.position.start.offset] !== '<' &&
          Array.isArray(value) &&
          value.length === 1 &&
          typeof value[0] === 'string' &&
          value[0].startsWith('language-')
        ) {
          // Remark adds the code-fence language class; it is not source HTML.
        } else if (libraryHtmlPolicy.attributes[tag]?.has(name)) {
          if (name === 'href' && (typeof value !== 'string' || !isSafeLibraryLink(value))) {
            issues.push('why_recommend contains an unsafe href.');
          } else if (name === 'title' && (typeof value !== 'string' || hasControl(value))) {
            issues.push('why_recommend contains an invalid title.');
          } else if (
            name === 'start' &&
            !(
              typeof value === 'number' &&
              Number.isInteger(value) &&
              value >= 1 &&
              value <= 2147483647
            )
          ) {
            issues.push('why_recommend contains an invalid list start.');
          } else if (name === 'align' && !['left', 'center', 'right'].includes(String(value))) {
            issues.push('why_recommend contains an invalid table alignment.');
          }
        } else {
          issues.push(`why_recommend <${tag}> has unsupported ${name}.`);
        }
      }
    }
    node.children?.forEach(visit);
  };
  visit(tree);
  return [...new Set(issues)];
}

function textContent(node: Node): string {
  if (node.type === 'text') return node.value ?? '';
  return (node.children ?? []).map(textContent).join('');
}

function safeNode(node: Node): SafeRichTextNode | null {
  if (node.type === 'text') return { type: 'text', value: node.value ?? '' };
  if (node.type !== 'root' && node.type !== 'element') return null;
  if (node.type === 'element' && !libraryHtmlPolicy.tags.has(node.tagName ?? '')) return null;

  const children = (node.children ?? [])
    .map(safeNode)
    .filter((child): child is SafeRichTextNode => child !== null);
  if (node.type === 'root') return { type: 'root', children };

  const tag = node.tagName!;
  const attributes = node.properties ?? {};
  if (tag === 'a' && typeof attributes.href === 'string' && !isSafeLibraryLink(attributes.href)) {
    return { type: 'text', value: textContent(node) };
  }
  const properties: NonNullable<SafeRichTextNode['properties']> = {};
  for (const [name, value] of Object.entries(attributes)) {
    if (name === 'style' && libraryHtmlPolicy.styledTags.has(tag) && typeof value === 'string') {
      const style = inspectLibraryStyle(value, tag).values;
      if (Object.keys(style).length) properties.style = style;
    } else if (
      name === 'href' &&
      tag === 'a' &&
      typeof value === 'string' &&
      isSafeLibraryLink(value)
    ) {
      properties.href = value;
    } else if (name === 'title' && tag === 'a' && typeof value === 'string' && !hasControl(value)) {
      properties.title = value;
    } else if (
      name === 'start' &&
      tag === 'ol' &&
      typeof value === 'number' &&
      Number.isInteger(value) &&
      value >= 1 &&
      value <= 2147483647
    ) {
      properties.start = value;
    } else if (
      name === 'align' &&
      (tag === 'th' || tag === 'td') &&
      typeof value === 'string' &&
      ['left', 'center', 'right'].includes(value)
    ) {
      properties.align = value;
    }
  }
  const heading = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'].includes(tag)
    ? `h${Math.min(Number(tag[1]) + 1, 6)}`
    : tag;
  return { type: 'element', tagName: heading, properties, children };
}

/** Parse and rebuild from the shared allowlist; source content is never changed. */
export function sanitizeLibraryRichText(
  source: string,
  format: LibraryRichTextFormat,
): { tree: SafeRichTextNode; issues: string[] } {
  const issues = validateLibraryRichText(source, format);
  try {
    const tree = safeNode(parseLibraryRichText(source, format));
    return { tree: tree ?? { type: 'root', children: [] }, issues };
  } catch {
    return { tree: { type: 'root', children: [] }, issues: ['why_recommend could not be parsed.'] };
  }
}

/** A conservative opt-in format switch: keep valid HTML source only when both parsers agree. */
export function prepareLegacyRichTextConversion(source: string): {
  source: string | null;
  issues: string[];
} {
  const legacy = sanitizeLibraryRichText(source, 'legacy_html');
  if (legacy.issues.length) return { source: null, issues: legacy.issues };
  const converted = sanitizeLibraryRichText(source, 'markdown_html');
  if (converted.issues.length) return { source: null, issues: converted.issues };
  const hasSensitiveWhitespace = (node: SafeRichTextNode): boolean =>
    (node.type === 'text' && /[\n\r\t]| {2}/.test(node.value ?? '')) ||
    Boolean(node.children?.some(hasSensitiveWhitespace));
  if (hasSensitiveWhitespace(legacy.tree)) {
    return { source: null, issues: ['Legacy whitespace or line breaks need manual review.'] };
  }
  if (JSON.stringify(legacy.tree) !== JSON.stringify(converted.tree)) {
    return { source: null, issues: ['Legacy and Markdown HTML structures differ.'] };
  }
  return { source, issues: [] };
}
