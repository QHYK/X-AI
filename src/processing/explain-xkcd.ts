import { JSDOM } from 'jsdom';

export type ExplainReference = { url: string; explanation: string };

export function extractExplanation(html: string): string | null {
  const document = new JSDOM(html).window.document;
  const heading = document.querySelector('#Explanation')?.closest('h2');
  if (!heading) return null;
  const paragraphs: string[] = [];
  for (
    let element = heading.nextElementSibling;
    element && !/^H[1-6]$/.test(element.tagName);
    element = element.nextElementSibling
  ) {
    if (!['P', 'UL', 'OL', 'DL', 'BLOCKQUOTE'].includes(element.tagName)) continue;
    const copy = element.cloneNode(true) as Element;
    copy
      .querySelectorAll('script,style,sup,.mw-editsection,.metadata,.ambox,.noprint')
      .forEach((node) => node.remove());
    const value = copy.textContent?.replace(/\s+/g, ' ').trim() ?? '';
    if (value && !/^incomplete explanation\.?$/i.test(value)) paragraphs.push(value);
  }
  const text = paragraphs.join('\n\n').slice(0, 8_000);
  return text.length >= 80 ? text : null;
}

export async function fetchExplainXkcd(
  number: number,
  request: typeof fetch = fetch,
): Promise<ExplainReference | null> {
  const url = `https://www.explainxkcd.com/wiki/index.php/${number}`;
  try {
    const response = await request(url, { signal: AbortSignal.timeout(10_000) });
    if (!response.ok) return null;
    const explanation = extractExplanation(await response.text());
    return explanation ? { url, explanation } : null;
  } catch (error) {
    console.warn(`[explain xkcd] ${number}:`, error);
    return null;
  }
}
