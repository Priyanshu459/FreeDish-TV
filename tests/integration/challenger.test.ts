import { spawn } from 'node:child_process';
import dns from 'node:dns';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/server/app.js';
import type { CatalogResponse, ProxyErrorBody } from '../../src/shared/types.js';

interface RunningServer {
  baseUrl: string;
  port: number;
  close: () => Promise<void>;
}

function startHttpServer(
  handler: http.RequestListener,
): Promise<RunningServer> {
  return new Promise((resolve, reject) => {
    const server = http.createServer(handler);
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        port: addr.port,
        close: () =>
          new Promise<void>((resClose) => {
            server.closeAllConnections?.();
            server.close(() => resClose());
          }),
      });
    });
  });
}

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address() as AddressInfo;
      const port = addr.port;
      srv.close(() => resolve(port));
    });
  });
}

const EXACT_PLAYLIST_LIMIT = 5 * 1024 * 1024;

function buildExactBytesPlaylist(targetBytes: number): Buffer {
  const header = '#EXTM3U\n#EXTINF:-1,ExactSize\nhttps://cdn.example.com/seg.ts\n';
  const headerBytes = Buffer.byteLength(header, 'utf8');
  if (targetBytes <= headerBytes) {
    return Buffer.from(header.slice(0, targetBytes), 'utf8');
  }
  const commentPrefix = '# ';
  const padLen = targetBytes - headerBytes - commentPrefix.length - 1;
  const commentLine = `${commentPrefix}${'A'.repeat(padLen)}\n`;
  const buf = Buffer.from(header + commentLine, 'utf8');
  if (buf.length !== targetBytes) {
    throw new Error(`Expected ${targetBytes} bytes, got ${buf.length}`);
  }
  return buf;
}

describe('Challenger SSRF, Concurrency, Backpressure, Boundary & Build Probes', () => {
  let upstream: RunningServer;
  let disallowedLoopback: RunningServer;
  let strictAppServer: RunningServer;
  let permissiveAppServer: RunningServer;

  let lastRawHeaders: string[] = [];
  let lastParsedHeaders: http.IncomingHttpHeaders = {};
  let activeDripSockets = 0;
  let dripClosedCount = 0;
  let dripClosedResolve: (() => void) | null = null;

  beforeAll(async () => {
    disallowedLoopback = await startHttpServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('#EXTM3U\n#EXTINF:-1,SecretInternal\nhttps://example.com/s.m3u8\n');
    });

    upstream = await startHttpServer((req, res) => {
      const urlObj = new URL(req.url ?? '/', 'http://127.0.0.1');
      lastRawHeaders = req.rawHeaders;
      lastParsedHeaders = req.headers;

      if (urlObj.pathname === '/master.m3u8') {
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
        res.end(
          [
            '#EXTM3U',
            '#EXT-X-VERSION:7',
            '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="Hindi",URI="audio/hi.m3u8"',
            '#EXT-X-I-FRAME-STREAM-INF:BANDWIDTH=100000,URI="iframe.m3u8"',
            '#EXT-X-SESSION-KEY:METHOD=AES-128,URI="session.key"',
            '#EXT-X-SESSION-DATA:DATA-ID="com.example",URI="meta.json"',
            '#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1920x1080',
            '1080p.m3u8',
          ].join('\n'),
        );
        return;
      }

      if (urlObj.pathname === '/segment.ts') {
        const id = urlObj.searchParams.get('id') ?? '0';
        const payload = Buffer.alloc(16 * 1024, id.charCodeAt(0) & 0xff);
        res.writeHead(200, {
          'Content-Type': 'video/mp2t',
          'Content-Length': String(payload.length),
        });
        res.end(payload);
        return;
      }

      if (urlObj.pathname === '/drip-video') {
        activeDripSockets += 1;
        res.writeHead(200, { 'Content-Type': 'video/mp2t' });
        const chunk = Buffer.alloc(1024, 0x47);
        res.write(chunk);
        const interval = setInterval(() => {
          if (!res.destroyed && !res.writableEnded) {
            res.write(chunk);
          }
        }, 20);
        res.on('close', () => {
          clearInterval(interval);
          activeDripSockets = Math.max(0, activeDripSockets - 1);
          dripClosedCount += 1;
          dripClosedResolve?.();
        });
        return;
      }

      if (urlObj.pathname === '/drip-peeked.bin') {
        activeDripSockets += 1;
        res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
        // Non-EXTM3U binary data >= 64 bytes so proxy switches from peeking to streaming
        const chunk = Buffer.alloc(512, 0xaa);
        res.write(chunk);
        const interval = setInterval(() => {
          if (!res.destroyed && !res.writableEnded) {
            res.write(chunk);
          }
        }, 20);
        res.on('close', () => {
          clearInterval(interval);
          activeDripSockets = Math.max(0, activeDripSockets - 1);
          dripClosedCount += 1;
          dripClosedResolve?.();
        });
        return;
      }

      if (urlObj.pathname === '/chunked-exact-5mb.m3u8') {
        const buf = buildExactBytesPlaylist(EXACT_PLAYLIST_LIMIT);
        // Explicitly omit Content-Length -> chunked transfer encoding
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
        const chunkSize = 64 * 1024;
        let offset = 0;
        const pump = () => {
          while (offset < buf.length) {
            const end = Math.min(offset + chunkSize, buf.length);
            const ok = res.write(buf.subarray(offset, end));
            offset = end;
            if (!ok) {
              res.once('drain', pump);
              return;
            }
          }
          res.end();
        };
        pump();
        return;
      }

      if (urlObj.pathname === '/chunked-over-5mb.m3u8') {
        const buf = buildExactBytesPlaylist(EXACT_PLAYLIST_LIMIT + 1);
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
        const chunkSize = 64 * 1024;
        let offset = 0;
        const pump = () => {
          while (offset < buf.length) {
            const end = Math.min(offset + chunkSize, buf.length);
            if (res.destroyed || res.writableEnded) return;
            const ok = res.write(buf.subarray(offset, end));
            offset = end;
            if (!ok) {
              res.once('drain', pump);
              return;
            }
          }
          if (!res.destroyed && !res.writableEnded) {
            res.end();
          }
        };
        pump();
        return;
      }

      if (urlObj.pathname === '/redirect-307-private') {
        res.writeHead(307, {
          Location: 'http://169.254.169.254/latest/meta-data/',
        });
        res.end();
        return;
      }

      if (urlObj.pathname === '/redirect-308-loopback-disallowed') {
        res.writeHead(308, {
          Location: `http://127.0.0.1:${disallowedLoopback.port}/secret.m3u8`,
        });
        res.end();
        return;
      }

      if (urlObj.pathname === '/redirect-307-ipv6-mapped') {
        res.writeHead(307, {
          Location: 'http://[::ffff:7f00:1]/secret.m3u8',
        });
        res.end();
        return;
      }

      if (urlObj.pathname === '/redirect-308-localhost-dot') {
        res.writeHead(308, {
          Location: `http://LOCALHOST.:${disallowedLoopback.port}/secret.m3u8`,
        });
        res.end();
        return;
      }

      if (urlObj.pathname === '/echo.m3u8') {
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
        res.end('#EXTM3U\n#EXTINF:-1,Echo\nseg.ts\n');
        return;
      }

      if (urlObj.pathname === '/stall-after-partial.ts') {
        res.writeHead(200, { 'Content-Type': 'video/mp2t' });
        res.write(Buffer.from([0x47, 0x40, 0x00, 0x10, 0xaa, 0xbb]));
        const keepOpen = setTimeout(() => {
          if (!res.destroyed && !res.writableEnded) {
            res.end();
          }
        }, 5_000);
        res.on('close', () => clearTimeout(keepOpen));
        return;
      }

      if (urlObj.pathname === '/healthy-slow-chunks.ts') {
        res.writeHead(200, { 'Content-Type': 'video/mp2t' });
        let count = 0;
        const interval = setInterval(() => {
          if (res.destroyed || res.writableEnded) {
            clearInterval(interval);
            return;
          }
          res.write(Buffer.alloc(16, 0x47));
          count += 1;
          if (count >= 4) {
            clearInterval(interval);
            res.end();
          }
        }, 120);
        res.on('close', () => clearInterval(interval));
        return;
      }

      res.writeHead(404);
      res.end('Not found');
    });

    strictAppServer = await startHttpServer(
      createApp({ disableLiveFetch: true }),
    );
    permissiveAppServer = await startHttpServer(
      createApp({
        disableLiveFetch: true,
        ssrfPolicy: { allowTestLoopbackPorts: [upstream.port] },
      }),
    );
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await Promise.all([
      permissiveAppServer.close(),
      strictAppServer.close(),
      upstream.close(),
      disallowedLoopback.close(),
    ]);
  });

  it.each([
    { label: 'decimal 127.0.0.1', url: 'http://2130706433/' },
    { label: 'hex 127.0.0.1', url: 'http://0x7f000001/' },
    { label: 'octal 127.0.0.1', url: 'http://0177.0.0.1/' },
    { label: 'shortened 127.1', url: 'http://127.1/' },
    { label: '0.0.0.0 / 0', url: 'http://0/' },
    { label: 'decimal metadata 169.254.169.254', url: 'http://2852039166/latest/meta-data/' },
    { label: 'hex metadata 169.254.169.254', url: 'http://0xa9fea9fe/latest/meta-data/' },
    { label: 'decimal 10.0.0.1', url: 'http://167772161/' },
    { label: 'IPv6 ::ffff:127.0.0.1', url: 'http://[::ffff:127.0.0.1]/' },
    { label: 'IPv6 ::ffff:7f00:1', url: 'http://[::ffff:7f00:1]/' },
    { label: 'IPv6 full ::ffff:127.0.0.1', url: 'http://[0:0:0:0:0:ffff:127.0.0.1]/' },
    { label: 'IPv6 ::ffff:169.254.169.254', url: 'http://[::ffff:169.254.169.254]/' },
    { label: 'IPv6 ::ffff:a9fe:a9fe', url: 'http://[::ffff:a9fe:a9fe]/' },
    { label: 'IPv6 ::ffff:10.0.0.1', url: 'http://[::ffff:10.0.0.1]/' },
    { label: 'IPv6 ::ffff:0a00:0001', url: 'http://[::ffff:0a00:0001]/' },
    { label: 'IPv6 ::ffff:192.168.1.1', url: 'http://[::ffff:192.168.1.1]/' },
    { label: 'IPv6 ::ffff:0:0', url: 'http://[::ffff:0:0]/' },
    { label: 'IPv6 unspecified ::', url: 'http://[::]/' },
    { label: 'IPv6 link-local fe80::1', url: 'http://[fe80::1]/' },
    { label: 'IPv6 ULA fc00::1', url: 'http://[fc00::1]/' },
    { label: 'IPv6 site-local fec0::1', url: 'http://[fec0::1]/' },
    { label: 'IPv6 NAT64 64:ff9b::7f00:1', url: 'http://[64:ff9b::7f00:1]/' },
    { label: 'IPv6 6to4 2002:7f00:1::', url: 'http://[2002:7f00:1::]/' },
    { label: 'IPv6 Teredo 2001:0::1', url: 'http://[2001:0::1]/' },
    { label: 'IPv6 Discard 100::1', url: 'http://[100::1]/' },
    { label: 'IPv6 Documentation 2001:db8::1', url: 'http://[2001:db8::1]/' },
    { label: 'dangerous port 22 (SSH)', url: 'http://93.184.216.34:22/' },
    { label: 'dangerous port 3306 (MySQL)', url: 'http://93.184.216.34:3306/' },
    { label: 'dangerous port 6379 (Redis)', url: 'http://93.184.216.34:6379/' },
    { label: 'mixed-case trailing dot LOCALHOST.', url: 'http://LOCALHOST./' },
    { label: 'mixed-case sub.LOCALHOST.', url: 'http://sub.LOCALHOST./' },
    { label: 'metadata.google.internal.', url: 'http://metadata.google.internal./' },
    { label: 'METADATA.GOOGLE.INTERNAL.', url: 'http://METADATA.GOOGLE.INTERNAL./' },
    { label: 'service.local.', url: 'http://service.local./' },
    { label: 'db.internal.', url: 'http://db.internal./' },
  ])('blocks SSRF bypass vector: $label ($url)', async ({ url }) => {
    const res = await fetch(
      `${strictAppServer.baseUrl}/api/proxy?url=${encodeURIComponent(url)}`,
    );
    expect(res.status).toBe(403);
    const body = (await res.json()) as ProxyErrorBody;
    expect(body.error.code).toBe('SSRF_BLOCKED');
  });

  it('blocks 307 and 308 cross-origin redirects into private/metadata/loopback IPs on /api/proxy and /api/playlists/fetch', async () => {
    for (const redirectPath of [
      '/redirect-307-private',
      '/redirect-308-loopback-disallowed',
      '/redirect-307-ipv6-mapped',
      '/redirect-308-localhost-dot',
    ]) {
      const targetUrl = `${upstream.baseUrl}${redirectPath}`;

      const proxyRes = await fetch(
        `${permissiveAppServer.baseUrl}/api/proxy?url=${encodeURIComponent(targetUrl)}`,
      );
      expect(proxyRes.status).toBe(403);
      const proxyBody = (await proxyRes.json()) as ProxyErrorBody;
      expect(proxyBody.error.code).toBe('SSRF_BLOCKED');

      const fetchRes = await fetch(
        `${permissiveAppServer.baseUrl}/api/playlists/fetch`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: targetUrl }),
        },
      );
      expect(fetchRes.status).toBe(403);
      const fetchBody = (await fetchRes.json()) as ProxyErrorBody;
      expect(fetchBody.error.code).toBe('SSRF_BLOCKED');
    }
  });

  it('strips CRLF from ua and rejects credentialed ref without header injection', async () => {
    const target = `${upstream.baseUrl}/echo.m3u8`;
    const res = await fetch(
      `${permissiveAppServer.baseUrl}/api/proxy?url=${encodeURIComponent(target)}&ua=${encodeURIComponent('Player/2.0\r\nX-Evil: injected\nHost: evil.com')}&ref=${encodeURIComponent('https://alice:s3cr3t@origin.example.com/watch')}`,
    );
    expect(res.status).toBe(200);
    await res.text();

    const headerKeys = lastRawHeaders
      .filter((_val, idx) => idx % 2 === 0)
      .map((k) => k.toLowerCase());
    expect(headerKeys).not.toContain('x-evil');
    expect(lastParsedHeaders['user-agent']).not.toMatch(/[\r\n]/);
    expect(lastParsedHeaders.referer).toBeUndefined();
  });

  it('enforces ALLOW_LOOPBACK_PROXY=1 boundaries (blocks non-allowlisted loopback ports and non-loopback domains resolving to loopback)', async () => {
    const prevAllow = process.env.ALLOW_LOOPBACK_PROXY;
    const prevPorts = process.env.PROXY_ALLOW_LOCAL_TEST_PORTS;

    process.env.ALLOW_LOOPBACK_PROXY = '1';
    process.env.PROXY_ALLOW_LOCAL_TEST_PORTS = String(upstream.port);

    const envAppServer = await startHttpServer(
      createApp({ disableLiveFetch: true }),
    );

    try {
      // Allowlisted loopback port works
      const allowedRes = await fetch(
        `${envAppServer.baseUrl}/api/proxy?url=${encodeURIComponent(`${upstream.baseUrl}/master.m3u8`)}`,
      );
      expect(allowedRes.status).toBe(200);
      const masterText = await allowedRes.text();
      expect(masterText).toContain('/api/proxy?url=');
      expect(masterText).toContain('audio%2Fhi.m3u8');
      expect(masterText).toContain('iframe.m3u8');
      expect(masterText).toContain('session.key');
      expect(masterText).toContain('meta.json');

      // Non-allowlisted loopback ports MUST remain blocked
      for (const blockedTarget of [
        `http://127.0.0.1:${disallowedLoopback.port}/secret.m3u8`,
        `http://localhost:${disallowedLoopback.port}/secret.m3u8`,
        `http://[::1]:${disallowedLoopback.port}/secret.m3u8`,
        `http://2130706433:${disallowedLoopback.port}/secret.m3u8`,
        `http://[::ffff:127.0.0.1]:${upstream.port}/master.m3u8`,
      ]) {
        const res = await fetch(
          `${envAppServer.baseUrl}/api/proxy?url=${encodeURIComponent(blockedTarget)}`,
        );
        expect(res.status).toBe(403);
        const body = (await res.json()) as ProxyErrorBody;
        expect(body.error.code).toBe('SSRF_BLOCKED');
      }

      // Non-loopback domain resolving to 127.0.0.1 on the allowlisted port MUST remain blocked
      const lookupSpy = vi
        .spyOn(dns, 'lookup')
        .mockImplementation(((
          _hostname: string,
          optsOrCb: unknown,
          maybeCb?: unknown,
        ) => {
          const cb = (
            typeof optsOrCb === 'function' ? optsOrCb : maybeCb
          ) as (err: NodeJS.ErrnoException | null, res: unknown, fam?: number) => void;
          const opts = typeof optsOrCb === 'object' && optsOrCb !== null
            ? (optsOrCb as { all?: boolean })
            : {};
          if (opts.all) {
            cb(null, [{ address: '127.0.0.1', family: 4 }]);
          } else {
            cb(null, '127.0.0.1', 4);
          }
        }) as typeof dns.lookup);

      try {
        const domainToLoopbackRes = await fetch(
          `${envAppServer.baseUrl}/api/proxy?url=${encodeURIComponent(`http://rebind-loopback.example.com:${upstream.port}/master.m3u8`)}`,
        );
        expect(domainToLoopbackRes.status).toBe(403);
        const body = (await domainToLoopbackRes.json()) as ProxyErrorBody;
        expect(body.error.code).toBe('SSRF_BLOCKED');
      } finally {
        lookupSpy.mockRestore();
      }
    } finally {
      await envAppServer.close();
      if (prevAllow === undefined) {
        delete process.env.ALLOW_LOOPBACK_PROXY;
      } else {
        process.env.ALLOW_LOOPBACK_PROXY = prevAllow;
      }
      if (prevPorts === undefined) {
        delete process.env.PROXY_ALLOW_LOCAL_TEST_PORTS;
      } else {
        process.env.PROXY_ALLOW_LOCAL_TEST_PORTS = prevPorts;
      }
    }
  });

  it('prevents DNS-rebinding TOCTOU between URL validation and socket connect', async () => {
    let callCount = 0;
    const lookupSpy = vi
      .spyOn(dns, 'lookup')
      .mockImplementation(((
        _hostname: string,
        optsOrCb: unknown,
        maybeCb?: unknown,
      ) => {
        callCount += 1;
        const cb = (
          typeof optsOrCb === 'function' ? optsOrCb : maybeCb
        ) as (err: NodeJS.ErrnoException | null, res: unknown, fam?: number) => void;
        const opts = typeof optsOrCb === 'object' && optsOrCb !== null
          ? (optsOrCb as { all?: boolean })
          : {};
        // First lookup (validateUpstreamUrl) returns public IP; second lookup (socket connect) rebinds to 127.0.0.1
        const ip = callCount === 1 ? '93.184.216.34' : '127.0.0.1';
        if (opts.all) {
          cb(null, [{ address: ip, family: 4 }]);
        } else {
          cb(null, ip, 4);
        }
      }) as typeof dns.lookup);

    try {
      const res = await fetch(
        `${permissiveAppServer.baseUrl}/api/proxy?url=${encodeURIComponent(`http://toctou.example.com:${upstream.port}/master.m3u8`)}`,
      );
      expect(res.status).toBe(403);
      const body = (await res.json()) as ProxyErrorBody;
      expect(body.error.code).toBe('SSRF_BLOCKED');
    } finally {
      lookupSpy.mockRestore();
    }
  });

  it('handles 15 concurrent playlist & segment requests plus mid-stream client aborts with clean upstream socket cleanup', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);

    try {
      // 15 concurrent requests (8 playlists + 7 binary segments)
      const concurrentTasks = Array.from({ length: 15 }, (_, idx) => {
        if (idx % 2 === 0) {
          return fetch(
            `${permissiveAppServer.baseUrl}/api/proxy?url=${encodeURIComponent(`${upstream.baseUrl}/master.m3u8?n=${idx}`)}`,
          ).then(async (r) => {
            expect(r.status).toBe(200);
            const txt = await r.text();
            expect(txt).toContain('/api/proxy?url=');
          });
        }
        const tag = String.fromCharCode(65 + idx);
        return fetch(
          `${permissiveAppServer.baseUrl}/api/proxy?url=${encodeURIComponent(`${upstream.baseUrl}/segment.ts?id=${tag}`)}`,
        ).then(async (r) => {
          expect(r.status).toBe(200);
          const buf = Buffer.from(await r.arrayBuffer());
          expect(buf.length).toBe(16 * 1024);
          expect(buf[0]).toBe(tag.charCodeAt(0) & 0xff);
        });
      });

      await Promise.all(concurrentTasks);

      // Mid-stream aborts on both direct video/mp2t and peeked application/octet-stream routes
      const beforeClosed = dripClosedCount;
      const abortStreams = ['/drip-video', '/drip-peeked.bin', '/drip-video', '/drip-peeked.bin'];

      const closedAllPromise = new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => {
          reject(
            new Error(
              `Timed out waiting for upstream sockets to close (closed=${dripClosedCount - beforeClosed}, active=${activeDripSockets})`,
            ),
          );
        }, 3000);
        dripClosedResolve = () => {
          if (dripClosedCount - beforeClosed >= abortStreams.length) {
            clearTimeout(timeout);
            dripClosedResolve = null;
            resolve();
          }
        };
      });

      await Promise.all(
        abortStreams.map(async (streamPath) => {
          const ac = new AbortController();
          const res = await fetch(
            `${permissiveAppServer.baseUrl}/api/proxy?url=${encodeURIComponent(`${upstream.baseUrl}${streamPath}`)}`,
            { signal: ac.signal },
          );
          expect(res.status).toBe(200);
          const reader = res.body!.getReader();
          const first = await reader.read();
          expect(first.done).toBe(false);
          ac.abort();
          await reader.cancel().catch(() => {});
        }),
      );

      await closedAllPromise;
      expect(activeDripSockets).toBe(0);

      // Server remains completely healthy after mid-stream aborts
      const healthRes = await fetch(`${permissiveAppServer.baseUrl}/api/health`);
      expect(healthRes.status).toBe(200);
      expect(await healthRes.json()).toEqual({ ok: true });
      expect(unhandled).toEqual([]);
    } finally {
      process.removeListener('unhandledRejection', onUnhandled);
    }
  });

  it('enforces exact 5 * 1024 * 1024 byte vs +1 byte chunked playlist boundary without Content-Length', async () => {
    // Exact 5 MB (5242880 bytes) without Content-Length -> 200
    const exactRes = await fetch(
      `${permissiveAppServer.baseUrl}/api/proxy?url=${encodeURIComponent(`${upstream.baseUrl}/chunked-exact-5mb.m3u8`)}`,
    );
    expect(exactRes.status).toBe(200);
    const exactBody = await exactRes.text();
    expect(exactBody).toContain('/api/proxy?url=https%3A%2F%2Fcdn.example.com%2Fseg.ts');

    // 5 MB + 1 byte (5242881 bytes) without Content-Length -> 502 PAYLOAD_TOO_LARGE
    const overRes = await fetch(
      `${permissiveAppServer.baseUrl}/api/proxy?url=${encodeURIComponent(`${upstream.baseUrl}/chunked-over-5mb.m3u8`)}`,
    );
    expect(overRes.status).toBe(502);
    const overJson = (await overRes.json()) as ProxyErrorBody;
    expect(overJson.error.code).toBe('PAYLOAD_TOO_LARGE');

    // Same exact boundary on POST /api/playlists/fetch without Content-Length
    const exactFetchRes = await fetch(
      `${permissiveAppServer.baseUrl}/api/playlists/fetch`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: `${upstream.baseUrl}/chunked-exact-5mb.m3u8`,
        }),
      },
    );
    expect(exactFetchRes.status).toBe(200);

    const overFetchRes = await fetch(
      `${permissiveAppServer.baseUrl}/api/playlists/fetch`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: `${upstream.baseUrl}/chunked-over-5mb.m3u8`,
        }),
      },
    );
    expect(overFetchRes.status).toBe(502);
    const overFetchJson = (await overFetchRes.json()) as ProxyErrorBody;
    expect(overFetchJson.error.code).toBe('PAYLOAD_TOO_LARGE');
  });

  it('starts built dist/server/index.js cleanly and serves /api/health, /api/catalog, and dist/client/', async () => {
    const distEntry = path.resolve(process.cwd(), 'dist', 'server', 'index.js');
    const distClientIndex = path.resolve(
      process.cwd(),
      'dist',
      'client',
      'index.html',
    );
    expect(fs.existsSync(distEntry)).toBe(true);
    expect(fs.existsSync(distClientIndex)).toBe(true);

    const port = await getFreePort();
    const child = spawn(process.execPath, [distEntry], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        HOST: '127.0.0.1',
        PORT: String(port),
        DISABLE_LIVE_FETCH: '1',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const baseUrl = `http://127.0.0.1:${port}`;
    try {
      let healthy = false;
      for (let i = 0; i < 40; i += 1) {
        try {
          const r = await fetch(`${baseUrl}/api/health`);
          if (r.status === 200) {
            const j = (await r.json()) as { ok: boolean };
            if (j.ok) {
              healthy = true;
              break;
            }
          }
        } catch {
          // Server still starting
        }
        await new Promise((r) => setTimeout(r, 100));
      }
      expect(healthy).toBe(true);

      const catRes = await fetch(`${baseUrl}/api/catalog`);
      expect(catRes.status).toBe(200);
      const catalog = (await catRes.json()) as CatalogResponse;
      expect(catalog.channels.length).toBeGreaterThanOrEqual(20);
      expect(catalog.channels.some((c) => c.sourceType === 'freedish')).toBe(true);
      expect(catalog.channels.some((c) => c.sourceType === 'international')).toBe(
        true,
      );

      const indexRes = await fetch(`${baseUrl}/`);
      expect(indexRes.status).toBe(200);
      const html = await indexRes.text();
      expect(html).toContain('<div id="root"></div>');
    } finally {
      child.kill('SIGTERM');
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          child.kill('SIGKILL');
          resolve();
        }, 2000);
        child.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  });

  it('closes binary pipe(res) cleanly on idle timeout after partial bytes without killing active chunked streaming', async () => {
    const shortTimeoutServer = await startHttpServer(
      createApp({
        disableLiveFetch: true,
        ssrfPolicy: { allowTestLoopbackPorts: [upstream.port] },
        proxyTimeoutMs: 250,
      }),
    );

    try {
      // Stalled after partial bytes -> must abort cleanly shortly after 250ms, not wait 5s
      const start = Date.now();
      const stalledRes = await fetch(
        `${shortTimeoutServer.baseUrl}/api/proxy?url=${encodeURIComponent(`${upstream.baseUrl}/stall-after-partial.ts`)}`,
      );
      expect(stalledRes.status).toBe(200);
      await expect(stalledRes.arrayBuffer()).rejects.toThrow();
      expect(Date.now() - start).toBeLessThan(2_000);

      // Active streaming sending chunks every 120ms (< 250ms idle) totaling ~480ms (> 250ms total) -> completes
      const healthyRes = await fetch(
        `${shortTimeoutServer.baseUrl}/api/proxy?url=${encodeURIComponent(`${upstream.baseUrl}/healthy-slow-chunks.ts`)}`,
      );
      expect(healthyRes.status).toBe(200);
      const healthyBuf = Buffer.from(await healthyRes.arrayBuffer());
      expect(healthyBuf.length).toBe(64);
    } finally {
      await shortTimeoutServer.close();
    }
  });
});
