import { fetchDiscoveryArticle } from '../discovery/fetch-content.js';
import type { ArticleDocument } from './article-fetch-cache.js';

type FirecrawlKeyName = 'FIRECRAWL_API_KEY' | 'FIRECRAWL_API_KEY_2' | 'FIRECRAWL_API_KEY_3';
type KeyChoice = { keyName: FirecrawlKeyName; apiKey: string };

function shanghaiDay(now: Date) {
  return Number(
    new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Shanghai',
      day: 'numeric',
    }).format(now),
  );
}

export function selectReadMoreFirecrawlKeys(
  now: Date = new Date(),
  environment: Record<string, string | undefined> = process.env,
): { preferredKeyName: FirecrawlKeyName; keys: KeyChoice[] } {
  const day = shanghaiDay(now);
  const order: FirecrawlKeyName[] =
    day <= 10
      ? ['FIRECRAWL_API_KEY', 'FIRECRAWL_API_KEY_2', 'FIRECRAWL_API_KEY_3']
      : day <= 20
        ? ['FIRECRAWL_API_KEY_2', 'FIRECRAWL_API_KEY_3', 'FIRECRAWL_API_KEY']
        : ['FIRECRAWL_API_KEY_3', 'FIRECRAWL_API_KEY', 'FIRECRAWL_API_KEY_2'];
  const seen = new Set<string>();
  const keys = order.flatMap((keyName) => {
    const apiKey = environment[keyName]?.trim();
    if (!apiKey || seen.has(apiKey)) return [];
    seen.add(apiKey);
    return [{ keyName, apiKey }];
  });
  return { preferredKeyName: order[0], keys };
}

function exhaustedArticle(url: string): ArticleDocument {
  return {
    url,
    finalUrl: url,
    fetchedAt: new Date().toISOString(),
    status: 'error',
    markdown: '',
    isComplete: false,
    metadata: {},
    coverImage: null,
    error: 'All configured Read More Firecrawl keys have exhausted their credits.',
    origin: 'fetch',
  };
}

/** Select at the paid request boundary, after Read More's summary and article caches. */
export async function fetchReadMoreArticle(
  url: string,
  options: {
    now?: Date;
    environment?: Record<string, string | undefined>;
    fetchImpl?: typeof fetch;
  } = {},
): Promise<ArticleDocument> {
  const selected = selectReadMoreFirecrawlKeys(options.now, options.environment);
  console.info('Read More Firecrawl key selection', {
    preferredKeyName: selected.preferredKeyName,
  });

  let attempts = 0;
  for (const choice of selected.keys) {
    let quotaExhausted = false;
    console.info('Read More Firecrawl request', {
      preferredKeyName: selected.preferredKeyName,
      actualKeyName: choice.keyName,
      switches: attempts,
    });
    attempts += 1;
    const result = await fetchDiscoveryArticle(url, {
      apiKey: choice.apiKey,
      maxRetries: 0,
      fetchImpl: options.fetchImpl,
      onHttpError(status) {
        // Firecrawl /v2/scrape uses HTTP 402 for exhausted credits or a denied key spend limit.
        quotaExhausted = status === 402;
      },
    });
    if (!quotaExhausted) return result;
    console.warn('Read More Firecrawl credits exhausted', {
      actualKeyName: choice.keyName,
      reason: 'HTTP 402 Payment Required',
      switches: attempts - 1,
    });
  }

  if (selected.keys.length === 0) {
    // Preserve the shared client's existing missing-key error path.
    return fetchDiscoveryArticle(url, { apiKey: '', maxRetries: 0, fetchImpl: options.fetchImpl });
  }
  console.error('Read More Firecrawl fetch failed', {
    preferredKeyName: selected.preferredKeyName,
    reason: 'All configured keys have exhausted their credits',
    switches: Math.max(0, attempts - 1),
  });
  return exhaustedArticle(url);
}
