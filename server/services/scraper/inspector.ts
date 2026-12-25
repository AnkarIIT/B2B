import { isIP } from 'node:net';
import { lookup } from 'node:dns/promises';

export interface InspectionResult {
  url: string | null;
  finalUrl?: string;
  reachable: boolean;
  httpStatus?: number;
  latencyMs?: number;
  https: boolean;
  redirected: boolean;
  title?: string;
  metaDescription?: string;
  openGraph: Record<string, string>;
  hasViewport: boolean;
  technologies: string[];
  gaps: string[];
  error?: string;
  inspectedAt: string;
}

const MAX_BYTES = 1_000_000;
const TIMEOUT_MS = 5_000;
const MAX_REDIRECTS = 3;
const domainLastCall = new Map<string, number>();

const TECH_SIGNATURES: Array<[string, RegExp]> = [
  ['WordPress', /wp-content|wp-includes/i],
  ['Shopify', /cdn\.shopify\.com|shopify\./i],
  ['Wix', /wix\.com|_wixstatic/i],
  ['Squarespace', /squarespace\.com/i],
  ['Webflow', /webflow\.com|d3e54v103j8qbb\.cloudfront/i],
  ['Google Analytics', /google-analytics\.com|gtag\(|googletagmanager\.com/i],
  ['Facebook Pixel', /connect\.facebook\.net.*fbevents|fbq\(/i],
  ['Calendly (booking)', /calendly\.com/i],
  ['Mindbody (booking)', /mindbodyonline\.com|clients\.mindbody\.io/i],
  ['Live chat', /tawk\.to|intercom\.io|crisp\.chat|jivochat|livechat/i],
];

function isPrivateIp(ip: string): boolean {
  if (isIP(ip) === 4) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  if (isIP(ip) === 6) {
    const lower = ip.toLowerCase();
    return lower === '::1' || lower.startsWith('fe8') || lower.startsWith('fe9') || lower.startsWith('fea')
      || lower.startsWith('feb') || lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('::ffff:127.')
      || lower.startsWith('::ffff:10.') || lower.startsWith('::ffff:192.168.');
  }
  return true;
}

export type HostResolver = (hostname: string) => Promise<string[]>;

const defaultResolver: HostResolver = async (hostname) => {
  const records = await lookup(hostname, { all: true, verbatim: true });
  return records.map((r) => r.address);
};

/** Throws on any SSRF-risky URL. Exported for tests. */
export async function assertPublicUrl(raw: string, resolveHost: HostResolver = defaultResolver): Promise<URL> {
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error('Invalid URL'); }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('Only http/https URLs are allowed');
  if (url.username || url.password) throw new Error('URLs with credentials are not allowed');
  if (url.port && url.port !== '80' && url.port !== '443') throw new Error('Non-standard ports are not allowed');
  const host = url.hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal') || !host.includes('.')) {
    throw new Error('Local/internal hosts are not allowed');
  }
  if (isIP(host)) {
    if (isPrivateIp(host)) throw new Error('Private/reserved IP addresses are not allowed');
  } else {
    const ips = await resolveHost(host).catch(() => []);
    if (ips.length > 0 && ips.some(isPrivateIp)) throw new Error('Host resolves to a private/reserved IP');
  }
  return url;
}

function metaContent(html: string, key: string): string | undefined {
  const re = new RegExp(`<meta[^>]+(?:property|name)=["']${key}["'][^>]*content=["']([^"']*)["']`, 'i');
  const re2 = new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]*(?:property|name)=["']${key}["']`, 'i');
  return (html.match(re)?.[1] ?? html.match(re2)?.[1])?.trim() || undefined;
}

export function parseInspectionHtml(html: string) {
  const title = html.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1]?.trim().replace(/\s+/g, ' ') || undefined;
  const openGraph: Record<string, string> = {};
  for (const key of ['og:title', 'og:description', 'og:image']) {
    const v = metaContent(html, key);
    if (v) openGraph[key] = v;
  }
  const technologies = TECH_SIGNATURES.filter(([, re]) => re.test(html)).map(([label]) => label);
  return {
    title,
    metaDescription: metaContent(html, 'description'),
    openGraph,
    hasViewport: /<meta[^>]+name=["']viewport["']/i.test(html),
    technologies,
  };
}

async function throttle(domain: string): Promise<void> {
  const now = Date.now();
  const last = domainLastCall.get(domain) ?? 0;
  const wait = last + 1_000 - now;
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  domainLastCall.set(domain, Date.now());
}

interface InspectOptions { fetchImpl?: typeof fetch; resolveHost?: HostResolver; timeoutMs?: number }

export async function inspectWebsite(rawUrl: string | null | undefined, opts: InspectOptions = {}): Promise<InspectionResult> {
  const inspectedAt = new Date().toISOString();
  const base: InspectionResult = {
    url: rawUrl ?? null, reachable: false, https: false, redirected: false,
    openGraph: {}, hasViewport: false, technologies: [], gaps: [], inspectedAt,
  };
  if (!rawUrl) return { ...base, gaps: ['No website URL on record'], error: 'no_website' };

  const fetchImpl = opts.fetchImpl ?? fetch;
  const resolveHost = opts.resolveHost ?? defaultResolver;
  const started = Date.now();
  let current: URL;
  try {
    current = await assertPublicUrl(rawUrl.startsWith('http') ? rawUrl : `https://${rawUrl}`, resolveHost);
  } catch (e) {
    return { ...base, error: e instanceof Error ? e.message : 'blocked_url', gaps: ['Website URL failed safety validation'] };
  }
  await throttle(current.hostname);

  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const res = await fetchImpl(current.toString(), {
        redirect: 'manual',
        signal: AbortSignal.timeout(opts.timeoutMs ?? TIMEOUT_MS),
        headers: { 'User-Agent': 'B2BSalesIntelEngine/0.1 (website inspection)', Accept: 'text/html' },
      });
      if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
        if (hop === MAX_REDIRECTS) return { ...base, httpStatus: res.status, error: 'too_many_redirects', gaps: ['Too many redirects'] };
        current = await assertPublicUrl(new URL(res.headers.get('location')!, current).toString(), resolveHost);
        continue;
      }
      const latencyMs = Date.now() - started;
      const text = (await res.text()).slice(0, MAX_BYTES);
      const parsed = parseInspectionHtml(text);
      const gaps = [
        ...(current.protocol !== 'https:' ? ['Website uses insecure HTTP (no HTTPS)'] : []),
        ...(res.status !== 200 ? [`Homepage returned HTTP ${res.status}`] : []),
        ...(!parsed.title ? ['Missing title tag'] : []),
        ...(!parsed.metaDescription ? ['Missing meta description'] : []),
        ...(!parsed.hasViewport ? ['Missing mobile viewport meta tag'] : []),
        ...(latencyMs > 3_000 ? [`Slow response (${(latencyMs / 1000).toFixed(1)}s)`] : []),
      ];
      return {
        ...base, reachable: res.status === 200, finalUrl: current.toString(), httpStatus: res.status,
        latencyMs, https: current.protocol === 'https:', redirected: hop > 0, ...parsed, gaps,
      };
    }
    return { ...base, error: 'too_many_redirects', gaps: ['Too many redirects'] };
  } catch (e) {
    const timeout = e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError');
    return {
      ...base, latencyMs: Date.now() - started,
      error: timeout ? 'Inspection timed out after 5s' : 'Website unreachable',
      gaps: [timeout ? 'Website inspection timed out (>5s)' : 'Website unreachable from server'],
    };
  }
}
