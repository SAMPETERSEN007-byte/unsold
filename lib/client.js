// Minimal read-only App Store Connect API client: auth, retries, rate limits, pagination, concurrency.
import { makeToken } from './auth.js';

export class ApiError extends Error {
  constructor(status, code, detail, url) {
    super(`${status ? `HTTP ${status} ` : ''}${code}${detail ? `: ${detail}` : ''}`);
    this.status = status;
    this.code = code;
    this.detail = detail;
    this.url = url;
  }
}

function limiter(max) {
  let active = 0;
  const queue = [];
  const pump = () => {
    if (active >= max || queue.length === 0) return;
    active++;
    const { fn, resolve, reject } = queue.shift();
    fn().then(resolve, reject).finally(() => {
      active--;
      pump();
    });
  };
  return (fn) =>
    new Promise((resolve, reject) => {
      queue.push({ fn, resolve, reject });
      pump();
    });
}

const MAX_PAGES = 100;

export function createClient({
  credentials,
  fetchImpl = globalThis.fetch,
  baseUrl = 'https://api.appstoreconnect.apple.com',
  concurrency = 4,
  timeoutMs = 30_000,
  retries = 4,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  now = () => Date.now(),
}) {
  const stats = { requests: 0, retries: 0, rateLimit: null };
  const limit = limiter(concurrency);
  let token = null;
  let tokenAt = 0;

  const bearer = () => {
    if (!token || now() - tokenAt > 15 * 60 * 1000) {
      token = makeToken(credentials, Math.floor(now() / 1000));
      tokenAt = now();
    }
    return token;
  };
  const backoff = (attempt) => Math.min(1000 * 2 ** attempt, 30_000);

  async function request(pathOrUrl) {
    const url = new URL(pathOrUrl, baseUrl).href;
    // links.next comes from the response, so never send the token anywhere but the API's own origin.
    if (new URL(url).origin !== new URL(baseUrl).origin) throw new ApiError(0, 'FOREIGN_URL', 'refused to send the token to another host', url);
    for (let attempt = 0; ; attempt++) {
      let res;
      try {
        stats.requests++;
        res = await fetchImpl(url, {
          headers: { Authorization: `Bearer ${bearer()}`, Accept: 'application/json' },
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (e) {
        if (attempt < retries) {
          stats.retries++;
          await sleep(backoff(attempt));
          continue;
        }
        throw new ApiError(0, 'NETWORK_ERROR', e.cause?.code || e.name || e.message, url);
      }
      const rateLimit = res.headers.get('x-rate-limit');
      if (rateLimit) stats.rateLimit = rateLimit;
      if ((res.status === 429 || res.status >= 500) && attempt < retries) {
        stats.retries++;
        const retryAfter = Number(res.headers.get('retry-after'));
        await sleep(retryAfter > 0 ? retryAfter * 1000 : backoff(attempt));
        continue;
      }
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        const err = body?.errors?.[0];
        throw new ApiError(res.status, err?.code || `HTTP_${res.status}`, err?.detail || err?.title || '', url);
      }
      if (body === null) throw new ApiError(res.status, 'BAD_RESPONSE', 'response was not JSON', url);
      return body;
    }
  }

  return {
    stats,
    get: (path) => limit(() => request(path)),

    /** A to-one relationship: its resource, or null when it has never been set. */
    async one(path) {
      try {
        const body = await limit(() => request(path));
        return body.data ?? null;
      } catch (e) {
        // The parent was just listed, so a 404 on its related resource means "not configured".
        if (e instanceof ApiError && e.status === 404) return null;
        throw e;
      }
    },

    /** Every row of a collection. Always follows links.next: `include=` lists silently stop at 10. */
    async all(path) {
      const data = [];
      let next = path;
      for (let pages = 0; next; pages++) {
        if (pages >= MAX_PAGES) throw new ApiError(0, 'TOO_MANY_PAGES', `more than ${MAX_PAGES} pages`, path);
        const url = next;
        const body = await limit(() => request(url));
        if (Array.isArray(body.data)) data.push(...body.data);
        next = body.links?.next || null;
      }
      return data;
    },
  };
}
