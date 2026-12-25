import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/server/app.js';
import { getFallbackChannels } from '../../src/server/data/fallbackCatalog.js';
import { CatalogService } from '../../src/server/services/catalogService.js';
import { extractFacets } from '../../src/shared/catalogFilter.js';
import type {
  CatalogResponse,
  ProxyErrorBody,
  StreamCheckResponse,
} from '../../src/shared/types.js';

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

describe('/api/catalog & /api/playlists/fetch integration', () => {
  let mockServer: RunningServer;
  let appServer: RunningServer;
  let strictAppServer: RunningServer;

  beforeAll(async () => {
    mockServer = await startHttpServer((req, res) => {
      const urlObj = new URL(req.url ?? '/', 'http://127.0.0.1');

      if (urlObj.pathname === '/feeds/in.m3u') {
        res.writeHead(200, { 'Content-Type': 'audio/x-mpegurl' });
        res.end(
          [
            '#EXTM3U',
            '#EXTINF:-1 tvg-id="DDNational.in@HD" group-title="Public",DD National HD (1080p)',
            'https://d3eyhgoylams0m.cloudfront.net/v1/manifest/93ce20f0f52760bf38be911ff4c91ed02aa2fd92/ed7bd2c7-8d10-4051-b397-2f6b90f99acb/2e9e32a4-c4f7-49c3-96d6-c4e7d3f77696/0.m3u8',
            '#EXTINF:-1 tvg-id="LiveRegional.in@HD" tvg-language="Marathi" group-title="Regional",DD Sahyadri Live',
            'https://live-mock.example.in/sahyadri/master.m3u8',
          ].join('\n'),
        );
        return;
      }

      if (urlObj.pathname === '/feeds/in-newer.m3u') {
        res.writeHead(200, { 'Content-Type': 'audio/x-mpegurl' });
        res.end(
          [
            '#EXTM3U',
            '#EXTINF:-1 tvg-id="DDNational.in@HD" tvg-country="India" tvg-language="Hindi" group-title="Public;Entertainment",DD National HD (1080p)',
            'https://newer-live.example.in/dd-national-hd/master.m3u8',
            '#EXTINF:-1 tvg-id="DDNews.in@SD" tvg-country="India" tvg-language="Hindi" group-title="News",DD News (1080p)',
            'https://newer-live.example.in/dd-news/index.m3u8',
          ].join('\n'),
        );
        return;
      }

      if (urlObj.pathname === '/feeds/in-ektv.m3u') {
        res.writeHead(200, { 'Content-Type': 'audio/x-mpegurl' });
        res.end(
          [
            '#EXTM3U',
            '#EXTINF:-1 tvg-id="DDNews.in@HD" tvg-country="India" tvg-language="Hindi" group-title="News",DD News HD (1080p)',
            'https://fta.ektv.in/live/117/117_0.m3u8',
            '#EXTINF:-1 tvg-id="DDIndia.in@SD" tvg-country="India" tvg-language="English" group-title="General",DD India (1080p)',
            'https://fta.ektv.in/live/119/119_0.m3u8',
          ].join('\n'),
        );
        return;
      }

      if (urlObj.pathname === '/feeds/int-unreliable.m3u') {
        res.writeHead(200, { 'Content-Type': 'audio/x-mpegurl' });
        res.end(
          [
            '#EXTM3U',
            '#EXTINF:-1 tvg-id="France24.fr@French" tvg-logo="https://example.org/f24-fr.png" group-title="News",France 24 (1080p)',
            'https://freem3u.xyz/api/live/play.m3u8?vid=10007',
            '#EXTINF:-1 tvg-id="France24.fr@English" tvg-logo="https://example.org/f24.png" group-title="News",France 24 English (1080p)',
            'https://freem3u.xyz/api/live/play.m3u8?vid=96',
            '#EXTINF:-1 tvg-id="NHKWorldJapan.jp@HD" tvg-logo="https://example.org/nhk.png" group-title="Culture;News",NHK World-Japan HD (1080p)',
            'https://freem3u.xyz/api/live/play.m3u8?vid=106',
          ].join('\n'),
        );
        return;
      }

      if (urlObj.pathname === '/feeds/int.m3u') {
        res.writeHead(200, { 'Content-Type': 'audio/x-mpegurl' });
        res.end(
          [
            '#EXTM3U',
            '#EXTINF:-1 tvg-id="LiveWorld.uk@HD" tvg-country="United Kingdom" tvg-language="English" group-title="News",World News Live (1080p)',
            'https://live-mock.example.org/world/master.m3u8',
          ].join('\n'),
        );
        return;
      }

      if (urlObj.pathname === '/feeds/int-pakistan.m3u') {
        res.writeHead(200, { 'Content-Type': 'audio/x-mpegurl' });
        res.end(
          [
            '#EXTM3U',
            '#EXTINF:-1 tvg-id="CartoonNetwork.pk@SD" tvg-country="Pakistan" tvg-language="Urdu" group-title="Kids",Cartoon Network (Pakistan)',
            'https://vodzong.mjunoon.tv:8087/streamtest/cartoon-network-87/live/87H/chunks.m3u8',
            '#EXTINF:-1 tvg-id="HarPalGeo.pk@SD" tvg-country="Pakistan" tvg-language="Urdu" group-title="Entertainment",HarPal Geo',
            'https://jk3lz82elw79-hls-live.5centscdn.com/harPalGeo/955ad3298db330b5ee880c2c9e6f23a0.sdp/playlist.m3u8',
            '#EXTINF:-1 tvg-id="HumTV.pk@SD" tvg-country="Pakistan" tvg-language="Urdu" group-title="Entertainment",Hum TV SD',
            'https://cdn4.mjunoon.tv:8087/streamtest/82M/chunks.m3u8',
            '#EXTINF:-1 tvg-id="ARYNews.pk@HD" tvg-country="PK" group-title="News",ARY News',
            'https://live.arynews.pk/ary/index.m3u8',
            '#EXTINF:-1 group-title="News",Samaa TV',
            'https://stream.example.com/samaa.m3u8',
            '#EXTINF:-1 group-title="News",PTV News',
            'https://stream.example.com/ptv.m3u8',
            '#EXTINF:-1 tvg-id="LiveWorld.uk@HD" tvg-country="United Kingdom" tvg-language="English" group-title="News",World News Live (1080p)',
            'https://live-mock.example.org/world/master.m3u8',
          ].join('\n'),
        );
        return;
      }

      if (urlObj.pathname === '/feeds/int-disney-capped.m3u') {
        res.writeHead(200, { 'Content-Type': 'audio/x-mpegurl' });
        const lines = [
          '#EXTM3U',
          '#EXTINF:-1 tvg-id="DisneyInternationalHD.in@SD" tvg-country="India" group-title="Kids",Disney International HD',
          'http://58.147.140.106:8000/play/a0bi/index.m3u8',
          '#EXTINF:-1 tvg-id="DisneyChannelLatinAmericaSouth.ar@SD" group-title="Kids",Disney Channel Latin America South',
          'https://bantel-cdn1.iptvperu.tv:1936/btnscrtn/disney-channel-key/chunks.m3u8',
          '#EXTINF:-1 tvg-id="DisneyChannel.se@SD" tvg-country="Sweden" group-title="Kids",Disney Channel Scandinavia',
          'http://edge02.cdn.omxx.net/live/se/se/disney/disney_channel/index.m3u8',
        ];
        for (let i = 1; i <= 1550; i += 1) {
          lines.push(
            `#EXTINF:-1 tvg-logo="https://img.example.com/f${i}.png" group-title="General",Filler Channel ${i} (1080p)`,
            `https://filler.example.org/stream/${i}/index.m3u8`,
          );
        }
        res.end(lines.join('\n'));
        return;
      }

      if (urlObj.pathname === '/playlists/custom.m3u8') {
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
        res.end(
          [
            '#EXTM3U',
            '#EXTINF:-1 tvg-country="India" tvg-language="Hindi" group-title="Documentary",Custom Test Channel 1 (1080p)',
            'https://stream.example.com/custom1.m3u8',
            '#EXTINF:-1 tvg-country="Japan" tvg-language="English" group-title="Culture",Custom Test Channel 2 (720p)',
            'https://stream.example.com/custom2.m3u8',
          ].join('\n'),
        );
        return;
      }

      if (urlObj.pathname === '/playlists/empty.m3u8') {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('#EXTM3U\n# Just comments, zero valid streams\n');
        return;
      }

      if (urlObj.pathname === '/playlists/html-page') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<!doctype html><html><body>Not a playlist</body></html>');
        return;
      }

      if (urlObj.pathname === '/streams/ok.m3u8') {
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
        res.end(
          [
            '#EXTM3U',
            '#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1280x720,CODECS="avc1.64001f,mp4a.40.2"',
            'level0.m3u8',
          ].join('\n'),
        );
        return;
      }

      if (urlObj.pathname === '/streams/hevc.m3u8') {
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
        res.end(
          [
            '#EXTM3U',
            '#EXT-X-STREAM-INF:BANDWIDTH=4500000,RESOLUTION=1920x1080,CODECS="hvc1.1.4.L120.90,mp4a.40.2"',
            'hevc0.m3u8',
          ].join('\n'),
        );
        return;
      }

      if (urlObj.pathname === '/streams/json-err.m3u8') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{"error":"token expired"}');
        return;
      }

      res.writeHead(404);
      res.end('Not Found');
    });

    const app = createApp({
      disableLiveFetch: true,
      ssrfPolicy: { allowTestLoopbackPorts: [mockServer.port] },
    });
    appServer = await startHttpServer(app);

    const strictApp = createApp({
      disableLiveFetch: true,
    });
    strictAppServer = await startHttpServer(strictApp);
  });

  afterAll(async () => {
    await Promise.all([
      appServer.close(),
      strictAppServer.close(),
      mockServer.close(),
    ]);
  });

  it('GET /api/catalog returns Indian Free Dish (Doordarshan / Sansad TV) and international FTA channels in fallback mode', async () => {
    const res = await fetch(`${appServer.baseUrl}/api/catalog`);
    expect(res.status).toBe(200);

    const data = (await res.json()) as CatalogResponse;
    expect(data.meta.usedFallback).toBe(true);
    expect(data.meta.sources).toHaveLength(2);
    expect(data.meta.sources.every((s) => s.status === 'fallback')).toBe(true);

    const names = data.channels.map((c) => c.name);
    expect(names).toContain('DD National HD');
    expect(names).toContain('DD News HD');
    expect(names).toContain('Sansad TV 1 HD');
    expect(names).toContain('DW English');
    expect(names).toContain('France 24 English');
    expect(names).toContain('Al Jazeera English');

    const freedish = data.channels.filter((c) => c.sourceType === 'freedish');
    const international = data.channels.filter((c) => c.sourceType === 'international');
    expect(freedish.length).toBeGreaterThanOrEqual(20);
    expect(international.length).toBeGreaterThanOrEqual(10);
  });

  it('CatalogService merges live M3U feeds with fallback channels, deduplicates by URL, and serves cached responses', async () => {
    const service = new CatalogService({
      ssrfPolicy: { allowTestLoopbackPorts: [mockServer.port] },
      liveFeeds: [
        {
          id: 'mock-in',
          label: 'Mock IN',
          url: `${mockServer.baseUrl}/feeds/in.m3u`,
          sourceType: 'freedish',
          defaultCountry: 'India',
        },
        {
          id: 'mock-int',
          label: 'Mock INT',
          url: `${mockServer.baseUrl}/feeds/int.m3u`,
          sourceType: 'international',
          defaultCountry: 'International',
        },
      ],
    });

    const first = await service.getCatalog();
    expect(first.meta.usedFallback).toBe(false);
    expect(first.meta.sources.map((s) => s.status)).toEqual(['live', 'live']);

    const names = first.channels.map((c) => c.name);
    expect(names).toContain('DD Sahyadri Live');
    expect(names).toContain('World News Live');
    // Deduplicated DD National HD URL appears once
    const ddNationalEntries = first.channels.filter(
      (c) => c.name === 'DD National HD',
    );
    expect(ddNationalEntries).toHaveLength(1);

    const second = await service.getCatalog();
    expect(second.meta.sources.map((s) => s.status)).toEqual(['cached', 'cached']);
  });

  it('POST /api/playlists/fetch imports valid remote M3U URLs and rejects empty, malformed, and SSRF targets', async () => {
    const okRes = await fetch(`${appServer.baseUrl}/api/playlists/fetch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: `${mockServer.baseUrl}/playlists/custom.m3u8`,
        name: 'My Remote List',
      }),
    });
    expect(okRes.status).toBe(200);
    const okBody = (await okRes.json()) as {
      name: string;
      sourceUrl: string;
      rawContent: string;
      channels: Array<{ name: string; sourceType: string }>;
    };
    expect(okBody.name).toBe('My Remote List');
    expect(okBody.channels).toHaveLength(2);
    expect(okBody.channels.map((c) => c.name)).toEqual([
      'Custom Test Channel 1',
      'Custom Test Channel 2',
    ]);
    expect(okBody.channels.every((c) => c.sourceType === 'imported')).toBe(true);

    const emptyRes = await fetch(`${appServer.baseUrl}/api/playlists/fetch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: `${mockServer.baseUrl}/playlists/empty.m3u8`,
      }),
    });
    expect(emptyRes.status).toBe(422);
    const emptyBody = (await emptyRes.json()) as ProxyErrorBody;
    expect(emptyBody.error.code).toBe('INVALID_STREAM_CONTENT');

    const htmlRes = await fetch(`${appServer.baseUrl}/api/playlists/fetch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: `${mockServer.baseUrl}/playlists/html-page`,
      }),
    });
    expect(htmlRes.status).toBe(502);
    const htmlBody = (await htmlRes.json()) as ProxyErrorBody;
    expect(htmlBody.error.code).toBe('INVALID_STREAM_CONTENT');

    const missingRes = await fetch(`${strictAppServer.baseUrl}/api/playlists/fetch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(missingRes.status).toBe(400);
    const missingBody = (await missingRes.json()) as ProxyErrorBody;
    expect(missingBody.error.code).toBe('MISSING_URL');

    const malformedRes = await fetch(`${strictAppServer.baseUrl}/api/playlists/fetch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'not-a-url' }),
    });
    expect(malformedRes.status).toBe(400);
    const malformedBody = (await malformedRes.json()) as ProxyErrorBody;
    expect(malformedBody.error.code).toBe('INVALID_URL');

    const ssrfRes = await fetch(`${strictAppServer.baseUrl}/api/playlists/fetch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'http://169.254.169.254/latest/meta-data/' }),
    });
    expect(ssrfRes.status).toBe(403);
    const ssrfBody = (await ssrfRes.json()) as ProxyErrorBody;
    expect(ssrfBody.error.code).toBe('SSRF_BLOCKED');
  });

  it('prefers live feed URLs over stale fallback URLs for matching channel identity and retains highlight metadata', async () => {
    const service = new CatalogService({
      ssrfPolicy: { allowTestLoopbackPorts: [mockServer.port] },
      liveFeeds: [
        {
          id: 'mock-in-newer',
          label: 'Mock IN Newer',
          url: `${mockServer.baseUrl}/feeds/in-newer.m3u`,
          sourceType: 'freedish',
          defaultCountry: 'India',
        },
        {
          id: 'mock-int',
          label: 'Mock INT',
          url: `${mockServer.baseUrl}/feeds/int.m3u`,
          sourceType: 'international',
          defaultCountry: 'International',
        },
      ],
    });

    const catalog = await service.getCatalog();
    const ddNational = catalog.channels.filter((c) =>
      c.tvgId?.toLowerCase().startsWith('ddnational.in'),
    );
    expect(ddNational).toHaveLength(1);
    expect(ddNational[0]?.url).toBe(
      'https://newer-live.example.in/dd-national-hd/master.m3u8',
    );
    expect(ddNational[0]?.isFreeDishHighlight).toBe(true);

    const ddNews = catalog.channels.filter((c) =>
      c.tvgId?.toLowerCase().startsWith('ddnews.in'),
    );
    expect(ddNews).toHaveLength(1);
    expect(ddNews[0]?.url).toBe(
      'https://newer-live.example.in/dd-news/index.m3u8',
    );
    expect(ddNews[0]?.isFreeDishHighlight).toBe(true);
  });

  it('fallback catalog contains no known dead legacy CloudFront hosts and no duplicate URLs', () => {
    const { freedish, international } = getFallbackChannels();
    const all = [...freedish, ...international];
    const urls = new Set<string>();

    for (const ch of all) {
      expect(ch.url).not.toContain('d3eyhgoylams0m.cloudfront.net');
      expect(ch.url).not.toContain('d1y2h1y2k4f6b0.cloudfront.net');
      expect(ch.url).not.toContain('abc-iview-mediapackagestreams-2.akamaized.net');
      expect(ch.url).not.toContain('cbcnewshd-f.akamaihd.net');
      expect(ch.url).not.toContain('ntv1.akamaized.net');
      expect(ch.url).not.toMatch(/^https?:\/\/fta\.ektv\.in\/live\/\d+\/\d+_0\.m3u8$/i);
      expect(urls.has(ch.url)).toBe(false);
      urls.add(ch.url);
    }

    const france24En = all.find((ch) => ch.name.toLowerCase().includes('france 24 english'));
    expect(france24En?.tvgId).toBe('France24.fr@English');
  });

  it('normalizes fta.ektv.in video-only sub-playlists to master.m3u8 for audio playback', async () => {
    const service = new CatalogService({
      ssrfPolicy: { allowTestLoopbackPorts: [mockServer.port] },
      liveFeeds: [
        {
          id: 'test-in-ektv',
          label: 'Test India Ektv',
          url: `${mockServer.baseUrl}/feeds/in-ektv.m3u`,
          sourceType: 'freedish',
          defaultCountry: 'India',
        },
        {
          id: 'test-int',
          label: 'Test International',
          url: `${mockServer.baseUrl}/feeds/int.m3u`,
          sourceType: 'international',
          defaultCountry: 'International',
        },
      ],
    });

    const catalog = await service.getCatalog();
    const ddNews = catalog.channels.find((c) => c.tvgId?.toLowerCase() === 'ddnews.in@hd');
    expect(ddNews?.url).toBe('https://fta.ektv.in/live/117/master.m3u8');

    const ddIndia = catalog.channels.find((c) => c.tvgId?.toLowerCase().startsWith('ddindia.in'));
    expect(ddIndia?.url).toBe('https://fta.ektv.in/live/119/master.m3u8');
  });

  it('prefers curated verified fallback URLs over unreliable freem3u.xyz live URLs and preserves live metadata', async () => {
    const service = new CatalogService({
      ssrfPolicy: { allowTestLoopbackPorts: [mockServer.port] },
      liveFeeds: [
        {
          id: 'test-in',
          label: 'Test India',
          url: `${mockServer.baseUrl}/feeds/in-newer.m3u`,
          sourceType: 'freedish',
          defaultCountry: 'India',
        },
        {
          id: 'test-int-unreliable',
          label: 'Test Int Unreliable',
          url: `${mockServer.baseUrl}/feeds/int-unreliable.m3u`,
          sourceType: 'international',
          defaultCountry: 'International',
        },
      ],
    });

    const catalog = await service.getCatalog();
    const f24En = catalog.channels.filter((c) => c.tvgId === 'France24.fr@English');
    expect(f24En).toHaveLength(1);
    expect(f24En[0]?.url).toContain('amg00106-france24-france24-samsunguk-qvpp8.amagi.tv');
    expect(f24En[0]?.logo).toBe('https://example.org/f24.png');

    const f24Fr = catalog.channels.filter((c) => c.tvgId === 'France24.fr@French');
    expect(f24Fr).toHaveLength(1);
    expect(f24Fr[0]?.url).toBe('https://freem3u.xyz/api/live/play.m3u8?vid=10007');

    const nhk = catalog.channels.filter((c) => c.tvgId === 'NHKWorldJapan.jp@HD');
    expect(nhk).toHaveLength(1);
    expect(nhk[0]?.url).toBe('https://cdn.pishow.tv/ott/live/455/master.m3u8');
    expect(nhk[0]?.logo).toBe('https://example.org/nhk.png');
  });

  it('POST /api/streams/check classifies ok, hevc_only, dead, invalid, and SSRF-blocked URLs and caps batch size at 20', async () => {
    const res = await fetch(`${appServer.baseUrl}/api/streams/check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        urls: [
          `${mockServer.baseUrl}/streams/ok.m3u8`,
          `${mockServer.baseUrl}/streams/hevc.m3u8`,
          `${mockServer.baseUrl}/streams/missing-404.m3u8`,
          `${mockServer.baseUrl}/streams/json-err.m3u8`,
          `${mockServer.baseUrl}/playlists/html-page`,
        ],
      }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as StreamCheckResponse;
    expect(body.results).toHaveLength(5);

    const byUrl = new Map(body.results.map((r) => [r.url, r]));
    expect(byUrl.get(`${mockServer.baseUrl}/streams/ok.m3u8`)?.status).toBe('ok');
    expect(byUrl.get(`${mockServer.baseUrl}/streams/hevc.m3u8`)?.status).toBe('hevc_only');
    expect(byUrl.get(`${mockServer.baseUrl}/streams/hevc.m3u8`)?.codecs).toContain('hvc1');
    expect(byUrl.get(`${mockServer.baseUrl}/streams/missing-404.m3u8`)?.status).toBe('dead');
    expect(byUrl.get(`${mockServer.baseUrl}/streams/missing-404.m3u8`)?.httpStatus).toBe(404);
    expect(byUrl.get(`${mockServer.baseUrl}/streams/json-err.m3u8`)?.status).toBe('invalid');
    expect(byUrl.get(`${mockServer.baseUrl}/playlists/html-page`)?.status).toBe('invalid');

    const ssrfRes = await fetch(`${strictAppServer.baseUrl}/api/streams/check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        urls: [
          'http://127.0.0.1:80/secret.m3u8',
          'http://169.254.169.254/latest/meta-data/',
        ],
      }),
    });
    expect(ssrfRes.status).toBe(200);
    const ssrfBody = (await ssrfRes.json()) as StreamCheckResponse;
    expect(ssrfBody.results.every((r) => r.status === 'blocked')).toBe(true);

    const overCap = await fetch(`${strictAppServer.baseUrl}/api/streams/check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        urls: Array.from({ length: 21 }, (_, i) => `https://example.com/${i}.m3u8`),
      }),
    });
    expect(overCap.status).toBe(400);

    const badBody = await fetch(`${strictAppServer.baseUrl}/api/streams/check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ urls: 'not-an-array' }),
    });
    expect(badBody.status).toBe(400);
  });

  it('excludes all Pakistani channels and facets from live and fallback catalogs while retaining Indian DD Kashir and DD Urdu', async () => {
    const service = new CatalogService({
      ssrfPolicy: { allowTestLoopbackPorts: [mockServer.port] },
      liveFeeds: [
        {
          id: 'test-in',
          label: 'Test IN',
          url: `${mockServer.baseUrl}/feeds/in.m3u`,
          sourceType: 'freedish',
          defaultCountry: 'India',
        },
        {
          id: 'test-int-pk',
          label: 'Test INT Pakistan',
          url: `${mockServer.baseUrl}/feeds/int-pakistan.m3u`,
          sourceType: 'international',
          defaultCountry: 'International',
        },
      ],
    });

    const catalog = await service.getCatalog();
    const facets = extractFacets(catalog.channels);
    expect(facets.countries).not.toContain('Pakistan');
    expect(facets.countries).not.toContain('PK');

    for (const ch of catalog.channels) {
      expect(ch.country.toLowerCase()).not.toBe('pakistan');
      expect(ch.tvgId ?? '').not.toMatch(/\.pk(?:@|$)/i);
      expect(ch.url.toLowerCase()).not.toContain('mjunoon.tv');
      expect(ch.name.toLowerCase()).not.toMatch(
        /\b(pakistan|harpal\s*geo|hum\s*tv|ary\s*news|samaa|ptv\s*news)\b/i,
      );
    }

    const ddKashir = catalog.channels.find((c) => c.name.includes('DD Kashir'));
    const ddUrdu = catalog.channels.find((c) => c.name.includes('DD Urdu'));
    expect(ddKashir?.country).toBe('India');
    expect(ddUrdu?.country).toBe('India');
  });

  it('excludes broken Disney hosts (58.147.140.106, bantel-cdn1.iptvperu.tv) and retains working Disney Channel above the 1500 cap', async () => {
    const service = new CatalogService({
      ssrfPolicy: { allowTestLoopbackPorts: [mockServer.port] },
      liveFeeds: [
        {
          id: 'test-in',
          label: 'Test IN',
          url: `${mockServer.baseUrl}/feeds/in.m3u`,
          sourceType: 'freedish',
          defaultCountry: 'India',
        },
        {
          id: 'test-int-disney',
          label: 'Test INT Disney Capped',
          url: `${mockServer.baseUrl}/feeds/int-disney-capped.m3u`,
          sourceType: 'international',
          defaultCountry: 'International',
        },
      ],
    });

    const catalog = await service.getCatalog();
    expect(catalog.channels.length).toBeLessThanOrEqual(1500);
    expect(catalog.channels.some((c) => c.url.includes('58.147.140.106'))).toBe(false);
    expect(catalog.channels.some((c) => c.url.includes('bantel-cdn1.iptvperu.tv'))).toBe(false);

    const workingUsDisney = catalog.channels.find(
      (c) => c.url === 'http://edge02.cdn.omxx.net/live/en/us/unit/disney_channel/index.m3u8',
    );
    const workingSeDisney = catalog.channels.find(
      (c) => c.url === 'http://edge02.cdn.omxx.net/live/se/se/disney/disney_channel/index.m3u8',
    );
    expect(workingUsDisney).toBeDefined();
    expect(workingSeDisney).toBeDefined();
  });

  it('DISABLE_LIVE_FETCH=1 fallback catalog includes working Disney Channel and zero Pakistani channels', async () => {
    const res = await fetch(`${appServer.baseUrl}/api/catalog`);
    expect(res.status).toBe(200);
    const data = (await res.json()) as CatalogResponse;
    expect(data.meta.usedFallback).toBe(true);

    const facets = extractFacets(data.channels);
    expect(facets.countries).not.toContain('Pakistan');

    expect(
      data.channels.some(
        (c) =>
          c.name.includes('Disney Channel') &&
          c.url === 'http://edge02.cdn.omxx.net/live/en/us/unit/disney_channel/index.m3u8',
      ),
    ).toBe(true);

    expect(data.channels.find((c) => c.name.includes('DD Kashir'))?.country).toBe('India');
    expect(data.channels.find((c) => c.name.includes('DD Urdu'))?.country).toBe('India');
  });
});
