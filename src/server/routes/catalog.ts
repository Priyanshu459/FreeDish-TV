import { Router } from 'express';
import type { Readable } from 'node:stream';
import { parseM3U } from '../../shared/m3uParser.js';
import type {
  ProxyErrorBody,
  StreamCheckResponse,
  StreamHealthResult,
} from '../../shared/types.js';
import {
  safeFetch,
  SsrfError,
  type SsrfPolicyOptions,
} from '../security/ssrf.js';
import type { CatalogService } from '../services/catalogService.js';

const MAX_PLAYLIST_BYTES = 5 * 1024 * 1024;
const STREAM_CHECK_MAX_URLS = 20;
const STREAM_CHECK_CONCURRENCY = 5;
const STREAM_CHECK_TIMEOUT_MS = 4_000;
const STREAM_CHECK_SAMPLE_BYTES = 64 * 1024;
const STREAM_CHECK_CACHE_TTL_MS = 5 * 60 * 1000;
const STREAM_CHECK_CACHE_MAX_ENTRIES = 500;
const REJECTED_MIME_PREFIXES = [
  'text/html',
  'application/xhtml+xml',
  'application/json',
  'application/xml',
  'text/xml',
  'image/svg+xml',
  'application/javascript',
  'text/javascript',
  'application/ecmascript',
  'text/ecmascript',
  'application/pdf',
  'text/css',
  'application/x-shockwave-flash',
];

export interface CatalogRouterOptions {
  catalogService: CatalogService;
  ssrfPolicy?: SsrfPolicyOptions;
  proxyTimeoutMs?: number;
}

function sendError(
  res: import('express').Response,
  statusCode: number,
  body: ProxyErrorBody,
): void {
  res.status(statusCode).json(body);
}

function extractMimeType(contentTypeHeader: string | string[] | undefined): string {
  const raw = Array.isArray(contentTypeHeader)
    ? contentTypeHeader[0]
    : contentTypeHeader;
  if (!raw) return '';
  return raw.split(';')[0]?.trim().toLowerCase() ?? '';
}

function isRejectedMimeType(mimeType: string): boolean {
  if (!mimeType) return false;
  return REJECTED_MIME_PREFIXES.some((prefix) => mimeType.startsWith(prefix));
}

function looksLikeMarkupOrJson(text: string): boolean {
  const trimmed = text.replace(/^\uFEFF/, '').trimStart().toLowerCase();
  return (
    trimmed.startsWith('<!doctype') ||
    trimmed.startsWith('<html') ||
    trimmed.startsWith('<?xml') ||
    trimmed.startsWith('<svg') ||
    trimmed.startsWith('<script') ||
    trimmed.startsWith('{')
  );
}

function derivePlaylistName(finalUrl: string, providedName?: unknown): string {
  if (typeof providedName === 'string' && providedName.trim()) {
    return providedName.trim();
  }
  try {
    const parsed = new URL(finalUrl);
    const segments = parsed.pathname.split('/').filter(Boolean);
    const lastSeg = segments[segments.length - 1];
    if (lastSeg) {
      const stem = lastSeg.replace(/\.(m3u8?|txt)$/i, '').trim();
      if (stem) return stem;
    }
    return parsed.hostname || 'Imported Playlist';
  } catch {
    return 'Imported Playlist';
  }
}

async function readBoundedPlaylistText(
  stream: Readable,
  maxBytes: number,
  timeoutMs: number,
  abortFn: () => void,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        abortFn();
        reject(
          new SsrfError(
            'UPSTREAM_TIMEOUT',
            504,
            'Timed out while reading playlist body.',
          ),
        );
      }
    }, timeoutMs);

    stream.on('data', (chunk: Buffer | string) => {
      if (settled) return;
      const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
      totalBytes += buf.length;
      if (totalBytes > maxBytes) {
        settled = true;
        clearTimeout(timer);
        abortFn();
        reject(
          new SsrfError(
            'PAYLOAD_TOO_LARGE',
            502,
            `Playlist exceeds the ${Math.round(maxBytes / (1024 * 1024))} MB maximum size limit.`,
          ),
        );
        return;
      }
      chunks.push(buf);
    });

    stream.on('end', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(Buffer.concat(chunks).toString('utf8'));
    });

    stream.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(
        new SsrfError(
          'UPSTREAM_NETWORK_ERROR',
          502,
          `Failed reading upstream playlist: ${err.message}`,
        ),
      );
    });
  });
}

function detectHevcOnlyManifest(text: string): { hevcOnly: boolean; codecs?: string } {
  const matches = [...text.matchAll(/CODECS="([^"]+)"/gi)].map((m) => m[1].trim());
  if (matches.length === 0) {
    return { hevcOnly: false };
  }
  const hasHevc = matches.some((c) => /\b(hvc1|hev1)\b/i.test(c));
  const hasSupportedVideo = matches.some((c) =>
    /\b(avc1|avc3|vp09|vp9|av01)\b/i.test(c),
  );
  return {
    hevcOnly: hasHevc && !hasSupportedVideo,
    codecs: matches.slice(0, 4).join(' | '),
  };
}

async function readStreamSampleBounded(
  stream: Readable,
  maxBytes: number,
  timeoutMs: number,
  abortFn: () => void,
): Promise<string> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(Buffer.concat(chunks).toString('utf8'));
    };

    const timer = setTimeout(() => {
      abortFn();
      finish();
    }, timeoutMs);

    stream.on('data', (chunk: Buffer | string) => {
      if (settled) return;
      const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
      const remaining = maxBytes - totalBytes;
      if (remaining <= 0) {
        abortFn();
        finish();
        return;
      }
      if (buf.length >= remaining) {
        chunks.push(buf.subarray(0, remaining));
        totalBytes += remaining;
        abortFn();
        finish();
        return;
      }
      chunks.push(buf);
      totalBytes += buf.length;
    });

    stream.on('end', finish);
    stream.on('error', finish);
  });
}

async function probeStreamHealth(
  rawUrl: string,
  ssrfPolicy?: SsrfPolicyOptions,
): Promise<StreamHealthResult> {
  const checkedAt = new Date().toISOString();
  const startedAt = Date.now();
  let upstreamAbort: (() => void) | null = null;

  try {
    const upstream = await safeFetch(rawUrl, {
      method: 'GET',
      timeoutMs: STREAM_CHECK_TIMEOUT_MS,
      ssrfPolicy,
      headers: {
        Accept: 'application/vnd.apple.mpegurl, audio/x-mpegurl, text/plain, */*',
        'User-Agent': 'FreeDish-World-FTA-TV/1.0',
      },
    });
    upstreamAbort = upstream.abort;

    if (upstream.status >= 400) {
      upstream.abort();
      return {
        url: rawUrl,
        status: 'dead',
        httpStatus: upstream.status,
        detail: `HTTP ${upstream.status}`,
        checkedAt,
      };
    }

    const mimeType = extractMimeType(upstream.headers['content-type']);
    if (isRejectedMimeType(mimeType)) {
      upstream.abort();
      return {
        url: rawUrl,
        status: 'invalid',
        httpStatus: upstream.status,
        detail: `Unsupported content type "${mimeType}"`,
        checkedAt,
      };
    }

    const remainingMs = Math.max(
      400,
      STREAM_CHECK_TIMEOUT_MS - (Date.now() - startedAt),
    );
    const sample = upstream.bodyStream
      ? await readStreamSampleBounded(
          upstream.bodyStream,
          STREAM_CHECK_SAMPLE_BYTES,
          remainingMs,
          upstream.abort,
        )
      : '';
    upstream.abort();

    const normalizedLead = sample.replace(/^\uFEFF/, '').trimStart();
    if (looksLikeMarkupOrJson(normalizedLead) || !normalizedLead.startsWith('#EXTM3U')) {
      return {
        url: rawUrl,
        status: 'invalid',
        httpStatus: upstream.status,
        detail: 'Response is not a valid HLS M3U8 playlist.',
        checkedAt,
      };
    }

    const codecCheck = detectHevcOnlyManifest(sample);
    if (codecCheck.hevcOnly) {
      return {
        url: rawUrl,
        status: 'hevc_only',
        httpStatus: upstream.status,
        ...(codecCheck.codecs ? { codecs: codecCheck.codecs } : {}),
        detail: 'Stream only offers H.265/HEVC video.',
        checkedAt,
      };
    }

    return {
      url: rawUrl,
      status: 'ok',
      httpStatus: upstream.status,
      ...(codecCheck.codecs ? { codecs: codecCheck.codecs } : {}),
      checkedAt,
    };
  } catch (err) {
    upstreamAbort?.();
    if (err instanceof SsrfError) {
      if (err.code === 'SSRF_BLOCKED' || err.code === 'UNSUPPORTED_SCHEME') {
        return { url: rawUrl, status: 'blocked', detail: err.message, checkedAt };
      }
      if (err.code === 'UPSTREAM_TIMEOUT') {
        return { url: rawUrl, status: 'timeout', detail: err.message, checkedAt };
      }
      if (err.code === 'INVALID_URL') {
        return { url: rawUrl, status: 'invalid', detail: err.message, checkedAt };
      }
      return { url: rawUrl, status: 'dead', detail: err.message, checkedAt };
    }
    return {
      url: rawUrl,
      status: 'dead',
      detail: err instanceof Error ? err.message : 'Stream probe failed.',
      checkedAt,
    };
  }
}

export function createCatalogRouter(options: CatalogRouterOptions): Router {
  const router = Router();
  const timeoutMs = options.proxyTimeoutMs ?? 10_000;
  const healthCache = new Map<string, { expiresAt: number; result: StreamHealthResult }>();

  const getCachedHealth = (url: string): StreamHealthResult | null => {
    const entry = healthCache.get(url);
    if (!entry) return null;
    if (Date.now() >= entry.expiresAt) {
      healthCache.delete(url);
      return null;
    }
    return entry.result;
  };

  const setCachedHealth = (url: string, result: StreamHealthResult): void => {
    if (healthCache.size >= STREAM_CHECK_CACHE_MAX_ENTRIES) {
      const firstKey = healthCache.keys().next().value;
      if (firstKey !== undefined) {
        healthCache.delete(firstKey);
      }
    }
    healthCache.set(url, {
      expiresAt: Date.now() + STREAM_CHECK_CACHE_TTL_MS,
      result,
    });
  };

  router.get('/catalog', async (_req, res) => {
    try {
      const catalog = await options.catalogService.getCatalog();
      res.status(200).json(catalog);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Failed to load TV catalog.';
      sendError(res, 502, {
        error: {
          code: 'UPSTREAM_NETWORK_ERROR',
          message,
        },
      });
    }
  });

  router.post('/streams/check', async (req, res) => {
    const body = req.body as Record<string, unknown> | undefined;
    if (!Array.isArray(body?.urls)) {
      sendError(res, 400, {
        error: {
          code: 'INVALID_URL',
          message: 'Request body must include a "urls" array.',
        },
      });
      return;
    }

    const rawUrls = body.urls
      .filter((item): item is string => typeof item === 'string')
      .map((u) => u.trim())
      .filter((u) => u.length > 0);

    if (rawUrls.length === 0 || rawUrls.length !== body.urls.length) {
      sendError(res, 400, {
        error: {
          code: 'INVALID_URL',
          message: 'All entries in "urls" must be non-empty URL strings.',
        },
      });
      return;
    }

    if (rawUrls.length > STREAM_CHECK_MAX_URLS) {
      sendError(res, 400, {
        error: {
          code: 'INVALID_URL',
          message: `Cannot check more than ${STREAM_CHECK_MAX_URLS} stream URLs per request.`,
        },
      });
      return;
    }

    const results: StreamHealthResult[] = new Array(rawUrls.length);
    const pendingIndices: number[] = [];

    for (let i = 0; i < rawUrls.length; i += 1) {
      const cached = getCachedHealth(rawUrls[i]);
      if (cached) {
        results[i] = cached;
      } else {
        pendingIndices.push(i);
      }
    }

    let cursor = 0;
    const workerCount = Math.min(STREAM_CHECK_CONCURRENCY, pendingIndices.length);
    const workers = Array.from({ length: workerCount }, async () => {
      while (cursor < pendingIndices.length) {
        const idx = pendingIndices[cursor];
        cursor += 1;
        const url = rawUrls[idx];
        const result = await probeStreamHealth(url, options.ssrfPolicy);
        setCachedHealth(url, result);
        results[idx] = result;
      }
    });

    await Promise.all(workers);

    const payload: StreamCheckResponse = { results };
    res.status(200).json(payload);
  });

  router.post('/playlists/fetch', async (req, res) => {
    const body = req.body as Record<string, unknown> | undefined;
    const rawUrl = typeof body?.url === 'string' ? body.url.trim() : '';

    if (!rawUrl) {
      sendError(res, 400, {
        error: {
          code: 'MISSING_URL',
          message: 'Missing required "url" field in request body.',
        },
      });
      return;
    }

    const startedAt = Date.now();
    let upstreamAbort: (() => void) | null = null;

    try {
      const upstream = await safeFetch(rawUrl, {
        method: 'GET',
        timeoutMs,
        ssrfPolicy: options.ssrfPolicy,
        headers: {
          Accept: 'audio/x-mpegurl, application/vnd.apple.mpegurl, text/plain, */*',
          'User-Agent': 'FreeDish-World-FTA-TV/1.0',
        },
      });
      upstreamAbort = upstream.abort;

      if (upstream.status >= 400) {
        upstream.abort();
        sendError(res, 502, {
          error: {
            code: 'UPSTREAM_HTTP_ERROR',
            message: `Upstream playlist server returned HTTP ${upstream.status}.`,
            upstreamStatus: upstream.status,
          },
        });
        return;
      }

      const mimeType = extractMimeType(upstream.headers['content-type']);
      if (isRejectedMimeType(mimeType)) {
        upstream.abort();
        sendError(res, 502, {
          error: {
            code: 'INVALID_STREAM_CONTENT',
            message: `Expected an M3U/M3U8 playlist, received "${mimeType}".`,
          },
        });
        return;
      }

      const contentLengthHeader = upstream.headers['content-length'];
      const contentLengthStr = Array.isArray(contentLengthHeader)
        ? contentLengthHeader[0]
        : contentLengthHeader;
      if (contentLengthStr) {
        const declaredBytes = Number(contentLengthStr);
        if (Number.isFinite(declaredBytes) && declaredBytes > MAX_PLAYLIST_BYTES) {
          upstream.abort();
          sendError(res, 502, {
            error: {
              code: 'PAYLOAD_TOO_LARGE',
              message: 'Playlist exceeds the 5 MB maximum size limit.',
            },
          });
          return;
        }
      }

      const remainingMs = Math.max(500, timeoutMs - (Date.now() - startedAt));
      const rawContent = upstream.bodyStream
        ? await readBoundedPlaylistText(
            upstream.bodyStream,
            MAX_PLAYLIST_BYTES,
            remainingMs,
            upstream.abort,
          )
        : '';

      if (looksLikeMarkupOrJson(rawContent)) {
        sendError(res, 502, {
          error: {
            code: 'INVALID_STREAM_CONTENT',
            message: 'Upstream returned HTML, XML, or JSON instead of an M3U playlist.',
          },
        });
        return;
      }

      const parsed = parseM3U(rawContent, { sourceType: 'imported' });
      if (parsed.channels.length === 0) {
        sendError(res, 422, {
          error: {
            code: 'INVALID_STREAM_CONTENT',
            message:
              'Playlist contained zero valid HTTP/HTTPS stream channels.',
          },
        });
        return;
      }

      res.status(200).json({
        name: derivePlaylistName(upstream.finalUrl, body?.name),
        sourceUrl: upstream.finalUrl,
        rawContent,
        channels: parsed.channels,
        stats: parsed.stats,
      });
    } catch (err) {
      upstreamAbort?.();
      if (err instanceof SsrfError) {
        sendError(res, err.statusCode, err.toProxyErrorBody());
        return;
      }
      const message =
        err instanceof Error ? err.message : 'Failed to fetch playlist.';
      sendError(res, 502, {
        error: {
          code: 'UPSTREAM_NETWORK_ERROR',
          message,
        },
      });
    }
  });

  return router;
}
