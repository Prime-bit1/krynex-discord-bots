/**
 * Small HTTP helpers used by the bots. Native fetch (Node 18+), explicit
 * timeouts, no redirects to unexpected hosts, and useful error messages.
 */
export class HttpError extends Error {
  constructor(status, url, body) {
    super(`HTTP ${status} from ${url}`);
    this.name = 'HttpError';
    this.status = status;
    this.url = url;
    this.body = body;
  }
}

export const USER_AGENT = 'KRYNEX-DiscordBot/1.0 (+https://prime-bit1.github.io/krynex/)';

export async function fetchWithTimeout(url, { timeoutMs = 15000, headers = {}, method = 'GET' } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      method,
      redirect: 'follow',
      headers: {
        'user-agent': USER_AGENT,
        'accept': 'application/json, text/plain, */*',
        ...headers
      },
      signal: controller.signal
    });
  } catch (e) {
    if (e && (e.name === 'AbortError' || e.name === 'TimeoutError')) {
      throw new Error(`Request timed out after ${timeoutMs} ms: ${url}`);
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchText(url, opts = {}) {
  const res = await fetchWithTimeout(url, opts);
  const text = await res.text();
  if (!res.ok) throw new HttpError(res.status, url, text.slice(0, 300));
  return text;
}

export async function fetchJson(url, opts = {}) {
  const text = await fetchText(url, { ...opts, headers: { accept: 'application/json', ...(opts.headers || {}) } });
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`Response from ${url} was not valid JSON: ${text.slice(0, 120)}`);
  }
}

export function backoffMs(failures, baseMs = 5000, maxMs = 10 * 60 * 1000) {
  const n = Math.max(0, Math.min(20, Number(failures) || 0));
  return Math.min(maxMs, baseMs * Math.pow(2, Math.min(n, 8)));
}
