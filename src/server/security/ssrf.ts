import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import type { LookupAddress } from 'node:dns';
import type { Readable } from 'node:stream';
import type { ProxyErrorBody } from '../../shared/types.js';

export type ProxyErrorCode = ProxyErrorBody['error']['code'];

export interface SsrfPolicyOptions {
  allowTestLoopbackPorts?: number[];
}

export interface SafeFetchOptions {
  method?: 'GET' | 'HEAD';
  headers?: Record<string, string>;
  timeoutMs?: number;
  ssrfPolicy?: SsrfPolicyOptions;
  maxRedirects?: number;
  signal?: AbortSignal;
}

export interface SafeFetchResponse {
  status: number;
  statusText: string;
  headers: http.IncomingHttpHeaders;
  bodyStream: Readable | null;
  finalUrl: string;
  abort: () => void;
}

export class SsrfError extends Error {
  public readonly code: ProxyErrorCode;
  public readonly statusCode: number;
  public readonly upstreamStatus?: number;

  constructor(
    code: ProxyErrorCode,
    statusCode: number,
    message: string,
    upstreamStatus?: number,
  ) {
    super(message);
    this.name = 'SsrfError';
    this.code = code;
    this.statusCode = statusCode;
    if (upstreamStatus !== undefined) {
      this.upstreamStatus = upstreamStatus;
    }
  }

  toProxyErrorBody(): ProxyErrorBody {
    return {
      error: {
        code: this.code,
        message: this.message,
        ...(this.upstreamStatus !== undefined
          ? { upstreamStatus: this.upstreamStatus }
          : {}),
      },
    };
  }
}

const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_REDIRECTS = 5;
const REDIRECT_STATUS_CODES = new Set([301, 302, 303, 307, 308]);

// Pooled keep-alive agents eliminate TCP+TLS handshake latency on repeated HLS segments.
// Every request still runs validateUpstreamUrl() before touching the socket pool, and
// loopback test ports bypass pooling entirely.
const httpKeepAliveAgent = new http.Agent({
  keepAlive: true,
  keepAliveMsecs: 15_000,
  maxSockets: 64,
  maxFreeSockets: 16,
  scheduling: 'lifo',
});

const httpsKeepAliveAgent = new https.Agent({
  keepAlive: true,
  keepAliveMsecs: 15_000,
  maxSockets: 64,
  maxFreeSockets: 16,
  scheduling: 'lifo',
});

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata.google.internal',
  'metadata.goog',
]);

const DANGEROUS_PORTS = new Set([
  1433, 3306, 3389, 5432, 6379, 9200, 11211, 27017,
]);

function isBlockedPort(port: number): boolean {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return true;
  }
  if (port < 1024 && port !== 80 && port !== 443) {
    return true;
  }
  return DANGEROUS_PORTS.has(port);
}

function getAllowedTestLoopbackPorts(policy?: SsrfPolicyOptions): Set<number> {
  const allowed = new Set<number>();

  if (policy?.allowTestLoopbackPorts) {
    for (const port of policy.allowTestLoopbackPorts) {
      if (Number.isInteger(port) && port > 0 && port <= 65535) {
        allowed.add(port);
      }
    }
  }

  if (
    process.env.ALLOW_LOOPBACK_PROXY === '1' &&
    process.env.PROXY_ALLOW_LOCAL_TEST_PORTS
  ) {
    for (const rawPort of process.env.PROXY_ALLOW_LOCAL_TEST_PORTS.split(',')) {
      const port = Number(rawPort.trim());
      if (Number.isInteger(port) && port > 0 && port <= 65535) {
        allowed.add(port);
      }
    }
  }

  return allowed;
}

function normalizeHostname(hostname: string): string {
  let clean = hostname.trim().toLowerCase();
  if (clean.startsWith('[') && clean.endsWith(']')) {
    clean = clean.slice(1, -1);
  }
  while (clean.endsWith('.')) {
    clean = clean.slice(0, -1);
  }
  return clean;
}

function isBlockedHostName(hostname: string): boolean {
  if (!hostname) {
    return true;
  }
  if (BLOCKED_HOSTNAMES.has(hostname)) {
    return true;
  }
  if (
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal')
  ) {
    return true;
  }
  return false;
}

function parseIpv4ToUint32(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) {
    return null;
  }
  let result = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) {
      return null;
    }
    const num = Number(part);
    if (num < 0 || num > 255) {
      return null;
    }
    result = ((result << 8) | num) >>> 0;
  }
  return result;
}

function isBlockedIpv4Uint32(n: number): boolean {
  const firstOctet = n >>> 24;
  const top16 = n >>> 16;
  const top24 = n >>> 8;

  // 0.0.0.0/8 ("this" network)
  if (firstOctet === 0) return true;
  // 10.0.0.0/8 (RFC1918)
  if (firstOctet === 10) return true;
  // 100.64.0.0/10 (CGNAT)
  if (((n & 0xffc00000) >>> 0) === 0x64400000) return true;
  // 127.0.0.0/8 (Loopback)
  if (firstOctet === 127) return true;
  // 169.254.0.0/16 (Link-local / cloud metadata)
  if (top16 === 0xa9fe) return true;
  // 172.16.0.0/12 (RFC1918)
  if (((n & 0xfff00000) >>> 0) === 0xac100000) return true;
  // 192.0.0.0/24 (IETF protocol assignments)
  if (top24 === 0xc00000) return true;
  // 192.0.2.0/24 (TEST-NET-1)
  if (top24 === 0xc00002) return true;
  // 192.168.0.0/16 (RFC1918)
  if (top16 === 0xc0a8) return true;
  // 198.18.0.0/15 (Benchmarking)
  if (((n & 0xfffe0000) >>> 0) === 0xc6120000) return true;
  // 198.51.100.0/24 (TEST-NET-2)
  if (top24 === 0xc63364) return true;
  // 203.0.113.0/24 (TEST-NET-3)
  if (top24 === 0xcb0071) return true;
  // 224.0.0.0/4 (Multicast) and 240.0.0.0/4 (Reserved / Broadcast)
  if ((n >>> 28) >= 0xe) return true;

  return false;
}

function parseIpv6Hextets(ip: string): number[] | null {
  const doubleColonParts = ip.split('::');
  if (doubleColonParts.length > 2) {
    return null;
  }

  const parseSide = (side: string): number[] | null => {
    if (!side) {
      return [];
    }
    const tokens = side.split(':');
    const out: number[] = [];
    for (let i = 0; i < tokens.length; i += 1) {
      const token = tokens[i];
      if (!token) {
        return null;
      }
      if (token.includes('.')) {
        if (i !== tokens.length - 1) {
          return null;
        }
        const ipv4 = parseIpv4ToUint32(token);
        if (ipv4 === null) {
          return null;
        }
        out.push((ipv4 >>> 16) & 0xffff, ipv4 & 0xffff);
      } else {
        if (!/^[0-9a-fA-F]{1,4}$/.test(token)) {
          return null;
        }
        out.push(Number.parseInt(token, 16));
      }
    }
    return out;
  };

  const left = parseSide(doubleColonParts[0] ?? '');
  if (left === null) {
    return null;
  }

  if (doubleColonParts.length === 1) {
    return left.length === 8 ? left : null;
  }

  const right = parseSide(doubleColonParts[1] ?? '');
  if (right === null) {
    return null;
  }

  const missing = 8 - (left.length + right.length);
  if (missing < 1) {
    return null;
  }

  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

function isLoopbackIpAddress(ip: string): boolean {
  const zoneIdx = ip.indexOf('%');
  const clean = (zoneIdx !== -1 ? ip.slice(0, zoneIdx) : ip).trim();
  if (net.isIPv4(clean)) {
    const n = parseIpv4ToUint32(clean);
    return n !== null && (n >>> 24) === 127;
  }
  if (net.isIPv6(clean)) {
    const h = parseIpv6Hextets(clean);
    if (!h) return false;
    if (
      h[0] === 0 &&
      h[1] === 0 &&
      h[2] === 0 &&
      h[3] === 0 &&
      h[4] === 0 &&
      h[5] === 0 &&
      h[6] === 0 &&
      h[7] === 1
    ) {
      return true;
    }
    if (
      h[0] === 0 &&
      h[1] === 0 &&
      h[2] === 0 &&
      h[3] === 0 &&
      h[4] === 0 &&
      h[5] === 0xffff
    ) {
      const ipv4 = ((h[6] << 16) | h[7]) >>> 0;
      return (ipv4 >>> 24) === 127;
    }
  }
  return false;
}

export function isBlockedIp(ip: string): boolean {
  const zoneIdx = ip.indexOf('%');
  const clean = (zoneIdx !== -1 ? ip.slice(0, zoneIdx) : ip).trim();
  if (!clean) {
    return true;
  }

  if (net.isIPv4(clean)) {
    const n = parseIpv4ToUint32(clean);
    return n === null ? true : isBlockedIpv4Uint32(n);
  }

  if (net.isIPv6(clean)) {
    const h = parseIpv6Hextets(clean);
    if (!h) {
      return true;
    }

    // ::/128 (unspecified)
    if (h.every((v) => v === 0)) {
      return true;
    }

    // ::1/128 (loopback)
    if (
      h[0] === 0 &&
      h[1] === 0 &&
      h[2] === 0 &&
      h[3] === 0 &&
      h[4] === 0 &&
      h[5] === 0 &&
      h[6] === 0 &&
      h[7] === 1
    ) {
      return true;
    }

    // fc00::/7 (Unique Local Address)
    if ((h[0] & 0xfe00) === 0xfc00) {
      return true;
    }

    // fe80::/10 (Link-Local)
    if ((h[0] & 0xffc0) === 0xfe80) {
      return true;
    }

    // fec0::/10 (Site-local, deprecated)
    if ((h[0] & 0xffc0) === 0xfec0) {
      return true;
    }

    // ff00::/8 (Multicast)
    if ((h[0] & 0xff00) === 0xff00) {
      return true;
    }

    // 100::/64 (Discard-Only Address Block)
    if (h[0] === 0x0100 && h[1] === 0 && h[2] === 0 && h[3] === 0) {
      return true;
    }

    // 64:ff9b::/96 (NAT64 well-known prefix)
    if (
      h[0] === 0x0064 &&
      h[1] === 0xff9b &&
      h[2] === 0 &&
      h[3] === 0 &&
      h[4] === 0 &&
      h[5] === 0
    ) {
      return true;
    }

    // 64:ff9b:1::/48 (NAT64 local-use prefix)
    if (h[0] === 0x0064 && h[1] === 0xff9b && h[2] === 0x0001) {
      return true;
    }

    // 2002::/16 (6to4)
    if (h[0] === 0x2002) {
      return true;
    }

    // 2001::/32 (Teredo)
    if (h[0] === 0x2001 && h[1] === 0x0000) {
      return true;
    }

    // 2001:2::/48 (Benchmarking)
    if (h[0] === 0x2001 && h[1] === 0x0002 && h[2] === 0x0000) {
      return true;
    }

    // 2001:20::/28 (ORCHIDv2)
    if (h[0] === 0x2001 && (h[1] & 0xfff0) === 0x0020) {
      return true;
    }

    // 2001:db8::/32 (Documentation)
    if (h[0] === 0x2001 && h[1] === 0x0db8) {
      return true;
    }

    // ::ffff:0:0:0/96 (IPv4-translated)
    if (
      h[0] === 0 &&
      h[1] === 0 &&
      h[2] === 0 &&
      h[3] === 0 &&
      h[4] === 0xffff &&
      h[5] === 0
    ) {
      return true;
    }

    // ::ffff:0:0/96 (IPv4-mapped IPv6 — both dotted ::ffff:127.0.0.1 and hex ::ffff:7f00:1)
    if (
      h[0] === 0 &&
      h[1] === 0 &&
      h[2] === 0 &&
      h[3] === 0 &&
      h[4] === 0 &&
      h[5] === 0xffff
    ) {
      const ipv4 = ((h[6] << 16) | h[7]) >>> 0;
      return isBlockedIpv4Uint32(ipv4);
    }

    // ::/96 (IPv4-compatible IPv6)
    if (
      h[0] === 0 &&
      h[1] === 0 &&
      h[2] === 0 &&
      h[3] === 0 &&
      h[4] === 0 &&
      h[5] === 0
    ) {
      const ipv4 = ((h[6] << 16) | h[7]) >>> 0;
      return isBlockedIpv4Uint32(ipv4);
    }

    return false;
  }

  return true;
}

function isLoopbackHostname(hostname: string): boolean {
  return (
    hostname === '127.0.0.1' ||
    hostname === 'localhost' ||
    hostname === '::1'
  );
}

function lookupAllWithTimeout(
  hostname: string,
  timeoutMs: number,
): Promise<LookupAddress[]> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        reject(
          new SsrfError(
            'UPSTREAM_TIMEOUT',
            504,
            `DNS lookup timed out for "${hostname}".`,
          ),
        );
      }
    }, timeoutMs);

    dns.lookup(hostname, { all: true }, (err, addresses) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      if (err) {
        reject(
          new SsrfError(
            'UPSTREAM_NETWORK_ERROR',
            502,
            `DNS resolution failed for "${hostname}": ${err.message}`,
          ),
        );
        return;
      }
      resolve(addresses);
    });
  });
}

export async function validateUpstreamUrl(
  rawUrl: string,
  policy?: SsrfPolicyOptions,
  dnsTimeoutMs = 5_000,
): Promise<{ url: URL; addresses: LookupAddress[]; loopbackTestAllowed: boolean }> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new SsrfError('INVALID_URL', 400, 'Malformed upstream URL.');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new SsrfError(
      'UNSUPPORTED_SCHEME',
      403,
      `Unsupported URL scheme "${parsed.protocol}". Only http and https are allowed.`,
    );
  }

  if (parsed.username || parsed.password) {
    throw new SsrfError(
      'SSRF_BLOCKED',
      403,
      'Embedded URL credentials are not permitted.',
    );
  }

  const hostname = normalizeHostname(parsed.hostname);
  if (!hostname) {
    throw new SsrfError('INVALID_URL', 400, 'URL is missing a valid hostname.');
  }

  const effectivePort = parsed.port
    ? Number(parsed.port)
    : parsed.protocol === 'https:'
      ? 443
      : 80;

  const allowedPorts = getAllowedTestLoopbackPorts(policy);
  const loopbackTestAllowed =
    isLoopbackHostname(hostname) && allowedPorts.has(effectivePort);

  if (loopbackTestAllowed) {
    if (hostname === '127.0.0.1') {
      return {
        url: parsed,
        addresses: [{ address: '127.0.0.1', family: 4 }],
        loopbackTestAllowed: true,
      };
    }
    if (hostname === '::1') {
      return {
        url: parsed,
        addresses: [{ address: '::1', family: 6 }],
        loopbackTestAllowed: true,
      };
    }
    const addresses = await lookupAllWithTimeout(hostname, dnsTimeoutMs);
    if (addresses.length === 0) {
      throw new SsrfError(
        'UPSTREAM_NETWORK_ERROR',
        502,
        `No DNS records found for "${hostname}".`,
      );
    }
    for (const entry of addresses) {
      if (!isLoopbackIpAddress(entry.address) && isBlockedIp(entry.address)) {
        throw new SsrfError(
          'SSRF_BLOCKED',
          403,
          'Target resolves to a blocked private or reserved IP address.',
        );
      }
    }
    return { url: parsed, addresses, loopbackTestAllowed: true };
  }

  if (isBlockedPort(effectivePort)) {
    throw new SsrfError(
      'SSRF_BLOCKED',
      403,
      `Blocked target port ${effectivePort}.`,
    );
  }

  if (isBlockedHostName(hostname)) {
    throw new SsrfError(
      'SSRF_BLOCKED',
      403,
      `Blocked local or internal hostname "${hostname}".`,
    );
  }

  const ipFamily = net.isIP(hostname);
  if (ipFamily !== 0) {
    if (isBlockedIp(hostname)) {
      throw new SsrfError(
        'SSRF_BLOCKED',
        403,
        `Blocked private or reserved IP address "${hostname}".`,
      );
    }
    return {
      url: parsed,
      addresses: [{ address: hostname, family: ipFamily }],
      loopbackTestAllowed: false,
    };
  }

  const addresses = await lookupAllWithTimeout(hostname, dnsTimeoutMs);
  if (addresses.length === 0) {
    throw new SsrfError(
      'UPSTREAM_NETWORK_ERROR',
      502,
      `No DNS records found for "${hostname}".`,
    );
  }

  for (const entry of addresses) {
    if (isBlockedIp(entry.address)) {
      throw new SsrfError(
        'SSRF_BLOCKED',
        403,
        `Hostname "${hostname}" resolved to a blocked private or reserved IP address.`,
      );
    }
  }

  return { url: parsed, addresses, loopbackTestAllowed: false };
}

type NodeLookupCallback = (
  err: NodeJS.ErrnoException | null,
  address: string | LookupAddress[],
  family?: number,
) => void;

function createSafeLookup(loopbackTestAllowed: boolean): net.LookupFunction {
  return (
    hostname: string,
    options: dns.LookupOneOptions | dns.LookupAllOptions | NodeLookupCallback,
    callback?: NodeLookupCallback,
  ) => {
    let opts: dns.LookupOptions;
    let cb: NodeLookupCallback;

    if (typeof options === 'function') {
      opts = {};
      cb = options;
    } else {
      opts = options ?? {};
      cb = callback!;
    }

    const wantAll = Boolean((opts as { all?: boolean }).all);
    const requestedFamily =
      typeof opts.family === 'number' && (opts.family === 4 || opts.family === 6)
        ? opts.family
        : 0;

    const cleanHost = normalizeHostname(hostname);

    const checkAddressAllowed = (addr: string): boolean => {
      if (loopbackTestAllowed && isLoopbackIpAddress(addr)) {
        return true;
      }
      return !isBlockedIp(addr);
    };

    const directFamily = net.isIP(cleanHost);
    if (directFamily !== 0) {
      if (!checkAddressAllowed(cleanHost)) {
        cb(
          new SsrfError(
            'SSRF_BLOCKED',
            403,
            `Connection to blocked IP address "${cleanHost}" denied.`,
          ) as unknown as NodeJS.ErrnoException,
          wantAll ? [] : '',
        );
        return;
      }
      if (requestedFamily !== 0 && requestedFamily !== directFamily) {
        const err = new Error(
          `Address family mismatch for ${cleanHost}`,
        ) as NodeJS.ErrnoException;
        err.code = 'ENOTFOUND';
        cb(err, wantAll ? [] : '');
        return;
      }
      if (wantAll) {
        cb(null, [{ address: cleanHost, family: directFamily }]);
      } else {
        cb(null, cleanHost, directFamily);
      }
      return;
    }

    dns.lookup(
      cleanHost,
      { all: true, verbatim: opts.verbatim },
      (err, addresses) => {
        if (err) {
          cb(err, wantAll ? [] : '');
          return;
        }
        if (!addresses || addresses.length === 0) {
          const notFound = new Error(
            `ENOTFOUND ${cleanHost}`,
          ) as NodeJS.ErrnoException;
          notFound.code = 'ENOTFOUND';
          cb(notFound, wantAll ? [] : '');
          return;
        }

        for (const entry of addresses) {
          if (!checkAddressAllowed(entry.address)) {
            cb(
              new SsrfError(
                'SSRF_BLOCKED',
                403,
                `DNS rebinding check blocked connection to "${entry.address}".`,
              ) as unknown as NodeJS.ErrnoException,
              wantAll ? [] : '',
            );
            return;
          }
        }

        const matching =
          requestedFamily === 0
            ? addresses
            : addresses.filter((entry) => entry.family === requestedFamily);

        if (matching.length === 0) {
          const notFound = new Error(
            `ENOTFOUND ${cleanHost}`,
          ) as NodeJS.ErrnoException;
          notFound.code = 'ENOTFOUND';
          cb(notFound, wantAll ? [] : '');
          return;
        }

        if (wantAll) {
          cb(null, matching);
        } else {
          cb(null, matching[0].address, matching[0].family);
        }
      },
    );
  };
}

function sendSingleHop(
  url: URL,
  loopbackTestAllowed: boolean,
  method: 'GET' | 'HEAD',
  headers: Record<string, string>,
  remainingMs: number,
  signal?: AbortSignal,
): Promise<{
  res: http.IncomingMessage;
  req: http.ClientRequest;
}> {
  return new Promise((resolve, reject) => {
    if (remainingMs <= 0) {
      reject(
        new SsrfError('UPSTREAM_TIMEOUT', 504, 'Upstream request timed out.'),
      );
      return;
    }

    if (signal?.aborted) {
      reject(
        new SsrfError('UPSTREAM_NETWORK_ERROR', 502, 'Request was aborted.'),
      );
      return;
    }

    const isHttps = url.protocol === 'https:';
    const transport = isHttps ? https : http;
    const hostname = normalizeHostname(url.hostname);
    const port = url.port ? Number(url.port) : isHttps ? 443 : 80;
    const pathWithQuery = `${url.pathname}${url.search}`;

    const requestHeaders: Record<string, string> = {
      ...headers,
      Host: url.host,
    };

    let settled = false;
    let timedOut = false;

    const lookup = createSafeLookup(loopbackTestAllowed);

    const reqOptions: https.RequestOptions = {
      protocol: url.protocol,
      hostname,
      port,
      path: pathWithQuery,
      method,
      headers: requestHeaders,
      agent: loopbackTestAllowed
        ? false
        : isHttps
          ? httpsKeepAliveAgent
          : httpKeepAliveAgent,
      lookup,
      ...(isHttps && net.isIP(hostname) === 0 ? { servername: hostname } : {}),
    };

    const req = transport.request(reqOptions, (res) => {
      if (settled) {
        res.destroy();
        return;
      }
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve({ res, req });
    });

    const timer = setTimeout(() => {
      if (!settled) {
        timedOut = true;
        settled = true;
        signal?.removeEventListener('abort', onAbort);
        req.destroy();
        reject(
          new SsrfError('UPSTREAM_TIMEOUT', 504, 'Upstream request timed out.'),
        );
      }
    }, remainingMs);

    const onAbort = () => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        req.destroy();
        reject(
          new SsrfError('UPSTREAM_NETWORK_ERROR', 502, 'Request was aborted.'),
        );
      }
    };

    signal?.addEventListener('abort', onAbort, { once: true });

    req.on('error', (err) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (timedOut) {
        reject(
          new SsrfError('UPSTREAM_TIMEOUT', 504, 'Upstream request timed out.'),
        );
        return;
      }
      if (err instanceof SsrfError) {
        reject(err);
        return;
      }
      reject(
        new SsrfError(
          'UPSTREAM_NETWORK_ERROR',
          502,
          `Upstream connection failed: ${err.message}`,
        ),
      );
    });

    req.end();
  });
}

export async function safeFetch(
  rawUrl: string,
  init: SafeFetchOptions = {},
): Promise<SafeFetchResponse> {
  const timeoutMs = init.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxRedirects = init.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
  const method: 'GET' | 'HEAD' = init.method ?? 'GET';
  const headers: Record<string, string> = { ...(init.headers ?? {}) };

  const deadline = Date.now() + timeoutMs;
  let currentUrl = rawUrl;
  let currentMethod: 'GET' | 'HEAD' = method;

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) {
      throw new SsrfError(
        'UPSTREAM_TIMEOUT',
        504,
        'Upstream request timed out.',
      );
    }

    const validated = await validateUpstreamUrl(
      currentUrl,
      init.ssrfPolicy,
      Math.min(remainingMs, 5_000),
    );

    const remainingAfterDns = deadline - Date.now();
    const { res, req } = await sendSingleHop(
      validated.url,
      validated.loopbackTestAllowed,
      currentMethod,
      headers,
      remainingAfterDns,
      init.signal,
    );

    const status = res.statusCode ?? 0;

    if (REDIRECT_STATUS_CODES.has(status)) {
      res.destroy();
      req.destroy();

      if (hop >= maxRedirects) {
        throw new SsrfError(
          'REDIRECT_LIMIT',
          502,
          `Exceeded maximum redirect limit (${maxRedirects}).`,
        );
      }

      const rawLocation = res.headers.location;
      const locationValue = Array.isArray(rawLocation)
        ? rawLocation[0]
        : rawLocation;

      if (!locationValue || !locationValue.trim()) {
        throw new SsrfError(
          'UPSTREAM_NETWORK_ERROR',
          502,
          `Upstream returned redirect status ${status} without a Location header.`,
        );
      }

      let nextUrl: URL;
      try {
        nextUrl = new URL(locationValue.trim(), validated.url);
      } catch {
        throw new SsrfError(
          'UPSTREAM_NETWORK_ERROR',
          502,
          'Upstream returned a malformed redirect Location header.',
        );
      }

      if (status === 303 && currentMethod !== 'HEAD') {
        currentMethod = 'GET';
      }
      currentUrl = nextUrl.toString();
      continue;
    }

    const abort = () => {
      res.destroy();
      req.destroy();
    };

    return {
      status,
      statusText: res.statusMessage ?? '',
      headers: res.headers,
      bodyStream: currentMethod === 'HEAD' ? null : res,
      finalUrl: validated.url.toString(),
      abort,
    };
  }

  throw new SsrfError(
    'REDIRECT_LIMIT',
    502,
    `Exceeded maximum redirect limit (${maxRedirects}).`,
  );
}
