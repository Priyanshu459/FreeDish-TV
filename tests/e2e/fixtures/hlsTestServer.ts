import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { ensureMultiResHlsFixture } from './generateHlsFixture.js';

export const E2E_HLS_PORT = 4179;
export const E2E_HLS_BASE_URL = `http://127.0.0.1:${E2E_HLS_PORT}`;

export interface HlsTestServer {
  baseUrl: string;
  fixtureDir: string;
  close: () => Promise<void>;
}

function getContentType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.m3u8' || ext === '.m3u') {
    return 'application/vnd.apple.mpegurl; charset=utf-8';
  }
  if (ext === '.ts') {
    return 'video/mp2t';
  }
  if (ext === '.vtt') {
    return 'text/vtt; charset=utf-8';
  }
  return 'application/octet-stream';
}

export async function startHlsTestServer(): Promise<HlsTestServer> {
  const masterPath = await ensureMultiResHlsFixture();
  const fixtureDir = path.dirname(masterPath);
  const openHangTimers = new Set<ReturnType<typeof setTimeout>>();

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url ?? '/', E2E_HLS_BASE_URL);
    const pathname = reqUrl.pathname;

    if (pathname === '/fail-502') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html><body>Stream temporarily offline</body></html>');
      return;
    }

    if (pathname === '/fail-404') {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Channel stream not found');
      return;
    }

    if (pathname === '/hang') {
      const timer = setTimeout(() => {
        openHangTimers.delete(timer);
        if (!res.writableEnded) {
          res.writeHead(504);
          res.end('Timed out');
        }
      }, 30_000);
      openHangTimers.add(timer);
      res.on('close', () => {
        clearTimeout(timer);
        openHangTimers.delete(timer);
      });
      return;
    }

    if (pathname === '/test-playlist.m3u') {
      res.writeHead(200, { 'Content-Type': 'audio/x-mpegurl; charset=utf-8' });
      res.end(
        [
          '#EXTM3U',
          '#EXTINF:-1 tvg-country="India" tvg-language="Hindi" group-title="Test",Test Multi-Res 1080p',
          `${E2E_HLS_BASE_URL}/master.m3u8`,
          '#EXTINF:-1 tvg-country="India" tvg-language="Hindi" group-title="Test",Offline Stream 502',
          `${E2E_HLS_BASE_URL}/fail-502`,
          '#EXTINF:-1 tvg-country="India" tvg-language="English" group-title="Test",Offline Stream 404',
          `${E2E_HLS_BASE_URL}/fail-404`,
        ].join('\n'),
      );
      return;
    }

    if (pathname === '/remote-playlist.m3u8') {
      res.writeHead(200, { 'Content-Type': 'audio/x-mpegurl; charset=utf-8' });
      res.end(
        [
          '#EXTM3U',
          '#EXTINF:-1 tvg-country="India" tvg-language="Tamil" group-title="Regional",Remote Imported Tamil HD (1080p)',
          `${E2E_HLS_BASE_URL}/master.m3u8?feed=remote1`,
          '#EXTINF:-1 tvg-country="United Kingdom" tvg-language="English" group-title="News",Remote Imported UK News (720p)',
          `${E2E_HLS_BASE_URL}/master.m3u8?feed=remote2`,
        ].join('\n'),
      );
      return;
    }

    const safeRel = path.posix.normalize(pathname).replace(/^\/+/, '');
    const candidate = path.resolve(fixtureDir, safeRel);
    if (!candidate.startsWith(fixtureDir) || !fs.existsSync(candidate)) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }

    const stat = fs.statSync(candidate);
    if (!stat.isFile()) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }

    res.writeHead(200, {
      'Content-Type': getContentType(candidate),
      'Content-Length': String(stat.size),
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store',
    });

    if (req.method === 'HEAD') {
      res.end();
      return;
    }

    fs.createReadStream(candidate).pipe(res);
  });

  await new Promise<void>((resolve, reject) => {
    server.on('error', reject);
    server.listen(E2E_HLS_PORT, '127.0.0.1', () => resolve());
  });

  return {
    baseUrl: E2E_HLS_BASE_URL,
    fixtureDir,
    close: () =>
      new Promise<void>((resolve) => {
        for (const timer of openHangTimers) {
          clearTimeout(timer);
        }
        openHangTimers.clear();
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}
