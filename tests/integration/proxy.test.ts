import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/server/app.js';
import { rewriteHlsPlaylist } from '../../src/server/routes/proxy.js';
import type { ProxyErrorBody } from '../../src/shared/types.js';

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

describe('GET/HEAD/OPTIONS /api/proxy integration', () => {
  let upstream: RunningServer;
  let permissiveAppServer: RunningServer;
  let strictAppServer: RunningServer;
  let timeoutAppServer: RunningServer;

  let lastUpstreamHeaders: http.IncomingHttpHeaders = {};
  const binarySegment = Buffer.from(
    Array.from({ length: 256 }, (_v, i) => i % 256),
  );

  beforeAll(async () => {
    upstream = await startHttpServer((req, res) => {
      const urlObj = new URL(req.url ?? '/', 'http://127.0.0.1');
      lastUpstreamHeaders = req.headers;

      if (urlObj.pathname === '/master.m3u8') {
        const body = [
          '#EXTM3U',
          '#EXT-X-VERSION:3',
          '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="English",URI="audio/eng.m3u8"',
          '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="sub",NAME="English",URI="/subs/eng.m3u8"',
          '#EXT-X-STREAM-INF:BANDWIDTH=3500000,RESOLUTION=1920x1080,AUDIO="aud",SUBTITLES="sub"',
          '/hls/1080p/index.m3u8',
          '#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360,AUDIO="aud",SUBTITLES="sub"',
          'variants/360p.m3u8',
        ].join('\n');
        res.writeHead(200, {
          'Content-Type': 'application/vnd.apple.mpegurl',
        });
        res.end(body);
        return;
      }

      if (urlObj.pathname === '/hls/1080p/index.m3u8') {
        const body = [
          '#EXTM3U',
          '#EXT-X-VERSION:7',
          '#EXT-X-TARGETDURATION:2',
          '#EXT-X-KEY:METHOD=AES-128,URI="keys/stream.key"',
          '#EXT-X-MAP:URI="/hls/1080p/init.mp4"',
          '#EXTINF:2.0,',
          'seg_000.ts',
          '#EXTINF:2.0,',
          '/segments/seg_001.m4s',
          '#EXT-X-ENDLIST',
        ].join('\n');
        res.writeHead(200, {
          'Content-Type': 'application/x-mpegURL',
        });
        res.end(body);
        return;
      }

      if (urlObj.pathname === '/media/segment.ts') {
        const rangeHeader = req.headers.range;
        if (rangeHeader) {
          const match = /^bytes=(\d+)-(\d*)$/.exec(rangeHeader);
          if (match) {
            const start = Number(match[1]);
            const end = match[2] ? Number(match[2]) : binarySegment.length - 1;
            const slice = binarySegment.subarray(start, end + 1);
            res.writeHead(206, {
              'Content-Type': 'video/mp2t',
              'Content-Length': String(slice.length),
              'Content-Range': `bytes ${start}-${end}/${binarySegment.length}`,
              'Accept-Ranges': 'bytes',
            });
            if (req.method !== 'HEAD') {
              res.end(slice);
            } else {
              res.end();
            }
            return;
          }
        }

        res.writeHead(200, {
          'Content-Type': 'video/mp2t',
          'Content-Length': String(binarySegment.length),
          'Accept-Ranges': 'bytes',
        });
        if (req.method !== 'HEAD') {
          res.end(binarySegment);
        } else {
          res.end();
        }
        return;
      }

      if (urlObj.pathname === '/echo-headers.m3u8') {
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
        res.end('#EXTM3U\n#EXTINF:2.0,\nseg.ts\n#EXT-X-ENDLIST\n');
        return;
      }

      if (urlObj.pathname === '/status-404') {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('Not Found');
        return;
      }

      if (urlObj.pathname === '/status-500') {
        res.writeHead(500, { 'Content-Type': 'text/plain' });
        res.end('Internal Server Error');
        return;
      }

      if (urlObj.pathname === '/html-error') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<!doctype html><html><body>Blocked</body></html>');
        return;
      }

      if (urlObj.pathname === '/json-error') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{"error":"offline"}');
        return;
      }

      if (urlObj.pathname === '/xml-error') {
        res.writeHead(200, { 'Content-Type': 'application/xml' });
        res.end('<Error><Code>AccessDenied</Code></Error>');
        return;
      }

      if (urlObj.pathname === '/disguised-html.m3u8') {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('   \n<!DOCTYPE html><html><body>Maintenance</body></html>');
        return;
      }

      if (urlObj.pathname === '/svg-xss') {
        res.writeHead(200, { 'Content-Type': 'image/svg+xml' });
        res.end('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>');
        return;
      }

      if (urlObj.pathname === '/js-payload') {
        res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' });
        res.end('alert(1);');
        return;
      }

      if (urlObj.pathname === '/app-js-payload') {
        res.writeHead(200, { 'Content-Type': 'application/javascript' });
        res.end('console.log(1);');
        return;
      }

      if (urlObj.pathname === '/pdf-payload') {
        res.writeHead(200, { 'Content-Type': 'application/pdf' });
        res.end('%PDF-1.4\n1 0 obj\n<<>>\nendobj');
        return;
      }

      if (urlObj.pathname === '/css-payload') {
        res.writeHead(200, { 'Content-Type': 'text/css' });
        res.end('body { background: red; }');
        return;
      }

      if (urlObj.pathname === '/disguised-svg.m3u8') {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('  <svg onload=alert(1)></svg>');
        return;
      }

      if (urlObj.pathname === '/disguised-script.m3u8') {
        res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
        res.end('<script>alert(1)</script>');
        return;
      }

      if (urlObj.pathname === '/oversized.m3u8') {
        const line = '#EXTINF:2.0,\nhttps://cdn.example.com/seg_0000001.ts\n';
        const repeatCount = Math.ceil((5 * 1024 * 1024 + 4096) / line.length);
        const hugePlaylist = `#EXTM3U\n${line.repeat(repeatCount)}`;
        res.writeHead(200, {
          'Content-Type': 'application/vnd.apple.mpegurl',
          'Content-Length': String(Buffer.byteLength(hugePlaylist)),
        });
        res.end(hugePlaylist);
        return;
      }

      if (urlObj.pathname.startsWith('/redirect-loop/')) {
        const step = Number(urlObj.pathname.split('/').pop() ?? '0');
        res.writeHead(302, {
          Location: `/redirect-loop/${step + 1}`,
        });
        res.end();
        return;
      }

      if (urlObj.pathname === '/redirect-to-metadata') {
        res.writeHead(302, {
          Location: 'http://169.254.169.254/latest/meta-data/',
        });
        res.end();
        return;
      }

      if (urlObj.pathname === '/redirect-to-loopback-disallowed') {
        res.writeHead(302, {
          Location: 'http://127.0.0.1:65432/secret.m3u8',
        });
        res.end();
        return;
      }

      if (urlObj.pathname === '/slow') {
        // Intentionally hang longer than timeoutAppServer's 250ms timeout
        const timer = setTimeout(() => {
          if (!res.writableEnded) {
            res.writeHead(200, { 'Content-Type': 'text/plain' });
            res.end('#EXTM3U\n');
          }
        }, 2_000);
        res.on('close', () => clearTimeout(timer));
        return;
      }

      res.writeHead(404);
      res.end('Unknown route');
    });

    const permissiveApp = createApp({
      disableLiveFetch: true,
      ssrfPolicy: { allowTestLoopbackPorts: [upstream.port] },
    });
    permissiveAppServer = await startHttpServer(permissiveApp);

    const strictApp = createApp({
      disableLiveFetch: true,
    });
    strictAppServer = await startHttpServer(strictApp);

    const timeoutApp = createApp({
      disableLiveFetch: true,
      ssrfPolicy: { allowTestLoopbackPorts: [upstream.port] },
      proxyTimeoutMs: 250,
    });
    timeoutAppServer = await startHttpServer(timeoutApp);
  });

  afterAll(async () => {
    await Promise.all([
      permissiveAppServer.close(),
      strictAppServer.close(),
      timeoutAppServer.close(),
      upstream.close(),
    ]);
  });

  it('handles CORS preflight OPTIONS /api/proxy', async () => {
    const res = await fetch(`${permissiveAppServer.baseUrl}/api/proxy`, {
      method: 'OPTIONS',
    });
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
  });

  it('rewrites master & variant HLS playlists including #EXT-X-KEY, #EXT-X-MAP, #EXT-X-MEDIA, relative and root-relative URIs', async () => {
    const masterUrl = `${upstream.baseUrl}/master.m3u8`;
    const res = await fetch(
      `${permissiveAppServer.baseUrl}/api/proxy?url=${encodeURIComponent(masterUrl)}&ua=TestPlayer%2F1.0&ref=${encodeURIComponent('https://broadcaster.example.com/watch')}`,
    );

    expect(res.status).toBe(200);
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    expect(res.headers.get('content-type')).toContain('mpegurl');

    const masterText = await res.text();
    const expectedUa = encodeURIComponent('TestPlayer/1.0');
    const expectedRef = encodeURIComponent('https://broadcaster.example.com/watch');

    expect(masterText).toContain(
      `URI="/api/proxy?url=${encodeURIComponent(`${upstream.baseUrl}/audio/eng.m3u8`)}&ua=${expectedUa}&ref=${expectedRef}"`,
    );
    expect(masterText).toContain(
      `URI="/api/proxy?url=${encodeURIComponent(`${upstream.baseUrl}/subs/eng.m3u8`)}&ua=${expectedUa}&ref=${expectedRef}"`,
    );
    expect(masterText).toContain(
      `/api/proxy?url=${encodeURIComponent(`${upstream.baseUrl}/hls/1080p/index.m3u8`)}&ua=${expectedUa}&ref=${expectedRef}`,
    );
    expect(masterText).toContain(
      `/api/proxy?url=${encodeURIComponent(`${upstream.baseUrl}/variants/360p.m3u8`)}&ua=${expectedUa}&ref=${expectedRef}`,
    );

    const variantUrl = `${upstream.baseUrl}/hls/1080p/index.m3u8`;
    const variantRes = await fetch(
      `${permissiveAppServer.baseUrl}/api/proxy?url=${encodeURIComponent(variantUrl)}`,
    );
    expect(variantRes.status).toBe(200);
    const variantText = await variantRes.text();

    expect(variantText).toContain(
      `URI="/api/proxy?url=${encodeURIComponent(`${upstream.baseUrl}/hls/1080p/keys/stream.key`)}"`,
    );
    expect(variantText).toContain(
      `URI="/api/proxy?url=${encodeURIComponent(`${upstream.baseUrl}/hls/1080p/init.mp4`)}"`,
    );
    expect(variantText).toContain(
      `/api/proxy?url=${encodeURIComponent(`${upstream.baseUrl}/hls/1080p/seg_000.ts`)}`,
    );
    expect(variantText).toContain(
      `/api/proxy?url=${encodeURIComponent(`${upstream.baseUrl}/segments/seg_001.m4s`)}`,
    );
  });

  it('streams binary media segments directly with Range (206) support and supports HEAD without body', async () => {
    const segUrl = `${upstream.baseUrl}/media/segment.ts`;

    const fullRes = await fetch(
      `${permissiveAppServer.baseUrl}/api/proxy?url=${encodeURIComponent(segUrl)}`,
    );
    expect(fullRes.status).toBe(200);
    expect(fullRes.headers.get('access-control-allow-origin')).toBe('*');
    expect(fullRes.headers.get('content-type')).toBe('video/mp2t');
    const fullBytes = Buffer.from(await fullRes.arrayBuffer());
    expect(fullBytes.equals(binarySegment)).toBe(true);

    const rangeRes = await fetch(
      `${permissiveAppServer.baseUrl}/api/proxy?url=${encodeURIComponent(segUrl)}`,
      { headers: { Range: 'bytes=16-63' } },
    );
    expect(rangeRes.status).toBe(206);
    expect(rangeRes.headers.get('content-range')).toBe('bytes 16-63/256');
    const rangeBytes = Buffer.from(await rangeRes.arrayBuffer());
    expect(rangeBytes.equals(binarySegment.subarray(16, 64))).toBe(true);

    const headRes = await fetch(
      `${permissiveAppServer.baseUrl}/api/proxy?url=${encodeURIComponent(segUrl)}`,
      { method: 'HEAD' },
    );
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get('content-length')).toBe('256');
    expect(headRes.headers.get('accept-ranges')).toBe('bytes');
    const headBody = await headRes.arrayBuffer();
    expect(headBody.byteLength).toBe(0);
  });

  it('forwards sanitized User-Agent and http(s) Referer while stripping CRLF and unsafe referers', async () => {
    const target = `${upstream.baseUrl}/echo-headers.m3u8`;
    const res = await fetch(
      `${permissiveAppServer.baseUrl}/api/proxy?url=${encodeURIComponent(target)}&ua=${encodeURIComponent('CleanUA/1.0\r\nX-Injected: evil')}&ref=${encodeURIComponent('https://origin.example.org/channel')}`,
    );
    expect(res.status).toBe(200);
    await res.text();
    expect(lastUpstreamHeaders['user-agent']).toBe('CleanUA/1.0X-Injected: evil');
    expect(lastUpstreamHeaders.referer).toBe('https://origin.example.org/channel');

    const badRefRes = await fetch(
      `${permissiveAppServer.baseUrl}/api/proxy?url=${encodeURIComponent(target)}&ref=${encodeURIComponent('http://user:pass@evil.example.com/')}`,
    );
    expect(badRefRes.status).toBe(200);
    await badRefRes.text();
    expect(lastUpstreamHeaders.referer).toBeUndefined();
  });

  it.each([
    { label: 'missing url', url: '', expectedStatus: 400, expectedCode: 'MISSING_URL' },
    { label: 'malformed url', url: 'not a valid url', expectedStatus: 400, expectedCode: 'INVALID_URL' },
    { label: 'file scheme', url: 'file:///etc/passwd', expectedStatus: 403, expectedCode: 'UNSUPPORTED_SCHEME' },
    { label: 'javascript scheme', url: 'javascript:alert(1)', expectedStatus: 403, expectedCode: 'UNSUPPORTED_SCHEME' },
    { label: 'embedded credentials', url: 'https://user:secret@example.com/live.m3u8', expectedStatus: 403, expectedCode: 'SSRF_BLOCKED' },
    { label: 'IPv4 loopback', url: 'http://127.0.0.1:4170/live.m3u8', expectedStatus: 403, expectedCode: 'SSRF_BLOCKED' },
    { label: 'localhost hostname', url: 'http://localhost:4170/live.m3u8', expectedStatus: 403, expectedCode: 'SSRF_BLOCKED' },
    { label: 'IPv6 loopback', url: 'http://[::1]/live.m3u8', expectedStatus: 403, expectedCode: 'SSRF_BLOCKED' },
    { label: 'IPv4-mapped IPv6 dotted loopback', url: 'http://[::ffff:127.0.0.1]/live.m3u8', expectedStatus: 403, expectedCode: 'SSRF_BLOCKED' },
    { label: 'IPv4-mapped IPv6 hex loopback', url: 'http://[::ffff:7f00:1]/live.m3u8', expectedStatus: 403, expectedCode: 'SSRF_BLOCKED' },
    { label: 'RFC1918 10.0.0.1', url: 'http://10.0.0.1/live.m3u8', expectedStatus: 403, expectedCode: 'SSRF_BLOCKED' },
    { label: 'AWS/cloud metadata 169.254.169.254', url: 'http://169.254.169.254/latest/meta-data/', expectedStatus: 403, expectedCode: 'SSRF_BLOCKED' },
    { label: 'RFC1918 192.168.1.1', url: 'http://192.168.1.1/live.m3u8', expectedStatus: 403, expectedCode: 'SSRF_BLOCKED' },
  ])(
    'strict SSRF policy rejects $label ($expectedStatus $expectedCode)',
    async ({ url, expectedStatus, expectedCode }) => {
      const endpoint = url
        ? `${strictAppServer.baseUrl}/api/proxy?url=${encodeURIComponent(url)}`
        : `${strictAppServer.baseUrl}/api/proxy`;
      const res = await fetch(endpoint);
      expect(res.status).toBe(expectedStatus);
      const body = (await res.json()) as ProxyErrorBody;
      expect(body.error.code).toBe(expectedCode);
    },
  );

  it('enforces redirect limits (502 REDIRECT_LIMIT) and blocks redirects into metadata/disallowed loopback IPs', async () => {
    const loopRes = await fetch(
      `${permissiveAppServer.baseUrl}/api/proxy?url=${encodeURIComponent(`${upstream.baseUrl}/redirect-loop/0`)}`,
    );
    expect(loopRes.status).toBe(502);
    const loopBody = (await loopRes.json()) as ProxyErrorBody;
    expect(loopBody.error.code).toBe('REDIRECT_LIMIT');

    const metaRes = await fetch(
      `${permissiveAppServer.baseUrl}/api/proxy?url=${encodeURIComponent(`${upstream.baseUrl}/redirect-to-metadata`)}`,
    );
    expect(metaRes.status).toBe(403);
    const metaBody = (await metaRes.json()) as ProxyErrorBody;
    expect(metaBody.error.code).toBe('SSRF_BLOCKED');

    const loopbackRedirectRes = await fetch(
      `${permissiveAppServer.baseUrl}/api/proxy?url=${encodeURIComponent(`${upstream.baseUrl}/redirect-to-loopback-disallowed`)}`,
    );
    expect(loopbackRedirectRes.status).toBe(403);
    const loopbackRedirectBody = (await loopbackRedirectRes.json()) as ProxyErrorBody;
    expect(loopbackRedirectBody.error.code).toBe('SSRF_BLOCKED');
  });

  it('returns structured 502/504 errors for HTTP 404/500, HTML/JSON/XML/disguised HTML, oversized playlists, and timeouts', async () => {
    const r404 = await fetch(
      `${permissiveAppServer.baseUrl}/api/proxy?url=${encodeURIComponent(`${upstream.baseUrl}/status-404`)}`,
    );
    expect(r404.status).toBe(502);
    const b404 = (await r404.json()) as ProxyErrorBody;
    expect(b404.error).toMatchObject({
      code: 'UPSTREAM_HTTP_ERROR',
      upstreamStatus: 404,
    });

    const r500 = await fetch(
      `${permissiveAppServer.baseUrl}/api/proxy?url=${encodeURIComponent(`${upstream.baseUrl}/status-500`)}`,
    );
    expect(r500.status).toBe(502);
    const b500 = (await r500.json()) as ProxyErrorBody;
    expect(b500.error).toMatchObject({
      code: 'UPSTREAM_HTTP_ERROR',
      upstreamStatus: 500,
    });

    for (const path of ['/html-error', '/json-error', '/xml-error', '/disguised-html.m3u8']) {
      const badRes = await fetch(
        `${permissiveAppServer.baseUrl}/api/proxy?url=${encodeURIComponent(`${upstream.baseUrl}${path}`)}`,
      );
      expect(badRes.status).toBe(502);
      const badBody = (await badRes.json()) as ProxyErrorBody;
      expect(badBody.error.code).toBe('INVALID_STREAM_CONTENT');
    }

    const hugeRes = await fetch(
      `${permissiveAppServer.baseUrl}/api/proxy?url=${encodeURIComponent(`${upstream.baseUrl}/oversized.m3u8`)}`,
    );
    expect(hugeRes.status).toBe(502);
    const hugeBody = (await hugeRes.json()) as ProxyErrorBody;
    expect(hugeBody.error.code).toBe('PAYLOAD_TOO_LARGE');

    const timeoutRes = await fetch(
      `${timeoutAppServer.baseUrl}/api/proxy?url=${encodeURIComponent(`${upstream.baseUrl}/slow`)}`,
    );
    expect(timeoutRes.status).toBe(504);
    const timeoutBody = (await timeoutRes.json()) as ProxyErrorBody;
    expect(timeoutBody.error.code).toBe('UPSTREAM_TIMEOUT');
  });

  it('rejects SVG, JS, CSS, PDF MIME types and disguised <svg>/<script> payloads with 502 INVALID_STREAM_CONTENT', async () => {
    for (const path of [
      '/svg-xss',
      '/js-payload',
      '/app-js-payload',
      '/pdf-payload',
      '/css-payload',
      '/disguised-svg.m3u8',
      '/disguised-script.m3u8',
    ]) {
      const res = await fetch(
        `${permissiveAppServer.baseUrl}/api/proxy?url=${encodeURIComponent(`${upstream.baseUrl}${path}`)}`,
      );
      expect(res.status, `Expected 502 for ${path}`).toBe(502);
      const body = (await res.json()) as ProxyErrorBody;
      expect(body.error.code).toBe('INVALID_STREAM_CONTENT');
    }
  });

  it('sets X-Content-Type-Options: nosniff, sandbox CSP, and X-Frame-Options: DENY on proxied playlists and media responses', async () => {
    const playlistRes = await fetch(
      `${permissiveAppServer.baseUrl}/api/proxy?url=${encodeURIComponent(`${upstream.baseUrl}/master.m3u8`)}`,
    );
    expect(playlistRes.status).toBe(200);
    expect(playlistRes.headers.get('x-content-type-options')).toBe('nosniff');
    expect(playlistRes.headers.get('content-security-policy')).toBe(
      "default-src 'none'; sandbox",
    );
    expect(playlistRes.headers.get('x-frame-options')).toBe('DENY');

    const mediaRes = await fetch(
      `${permissiveAppServer.baseUrl}/api/proxy?url=${encodeURIComponent(`${upstream.baseUrl}/media/segment.ts`)}`,
    );
    expect(mediaRes.status).toBe(200);
    expect(mediaRes.headers.get('x-content-type-options')).toBe('nosniff');
    expect(mediaRes.headers.get('content-security-policy')).toBe(
      "default-src 'none'; sandbox",
    );
    expect(mediaRes.headers.get('x-frame-options')).toBe('DENY');
  });

  it('rewriteHlsPlaylist neutralizes non-http(s) URI attributes to URI="" and comments out blocked segment URIs', () => {
    const rawPlaylist = [
      '#EXTM3U',
      '#EXT-X-KEY:METHOD=AES-128,URI="javascript:alert(1)"',
      '#EXT-X-MAP:URI="file:///etc/passwd"',
      '#EXTINF:2.0,',
      'javascript:alert(1)',
      '#EXTINF:2.0,',
      'file:///etc/passwd',
      '#EXTINF:2.0,',
      'seg_001.ts',
    ].join('\n');

    const rewritten = rewriteHlsPlaylist(
      rawPlaylist,
      'https://cdn.example.com/live/master.m3u8',
    );
    const lines = rewritten.split('\n');
    expect(lines[1]).toBe('#EXT-X-KEY:METHOD=AES-128,URI=""');
    expect(lines[2]).toBe('#EXT-X-MAP:URI=""');
    expect(lines[4]).toBe('# blocked-uri');
    expect(lines[6]).toBe('# blocked-uri');
    expect(lines[8]).toBe(
      '/api/proxy?url=https%3A%2F%2Fcdn.example.com%2Flive%2Fseg_001.ts',
    );
    expect(rewritten).not.toContain('javascript:');
    expect(rewritten).not.toContain('file:///');
  });

  it('sanitizes and omits invalid Range headers instead of forwarding them upstream', async () => {
    const target = `${upstream.baseUrl}/echo-headers.m3u8`;
    const res = await fetch(
      `${permissiveAppServer.baseUrl}/api/proxy?url=${encodeURIComponent(target)}`,
      { headers: { Range: 'items=0-10; evil=1' } },
    );
    expect(res.status).toBe(200);
    await res.text();
    expect(lastUpstreamHeaders.range).toBeUndefined();
  });
});
