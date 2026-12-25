import { Router, type Response } from 'express';
import type { ProxyErrorBody } from '../../shared/types.js';
import {
  safeFetch,
  SsrfError,
  type SsrfPolicyOptions,
} from '../security/ssrf.js';

const MAX_PLAYLIST_BYTES = 5 * 1024 * 1024;
const LEAD_PEEK_BYTES = 4096;

const REJECTED_MIME_PREFIXES = [
  'text/html',
  'application/xhtml+xml',
  'application/json',
  'application/xml',
  'text/xml',
];

export interface ProxyRouterOptions {
  ssrfPolicy?: SsrfPolicyOptions;
  proxyTimeoutMs?: number;
}

function applyCorsHeaders(res: Response): void {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Range, Content-Type');
  res.setHeader(
    'Access-Control-Expose-Headers',
    'Content-Length, Content-Range, Content-Type',
  );
}

function sendProxyError(
  res: Response,
  statusCode: number,
  body: ProxyErrorBody,
): void {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  applyCorsHeaders(res);
  res.status(statusCode).json(body);
}

function sanitizeUserAgent(rawUa: unknown): string | undefined {
  if (typeof rawUa !== 'string') {
    return undefined;
  }
  let clean = '';
  for (let i = 0; i < rawUa.length; i += 1) {
    const code = rawUa.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) {
      clean += rawUa[i];
    }
  }
  clean = clean.trim();
  return clean || undefined;
}

function sanitizeReferer(rawRef: unknown): string | undefined {
  if (typeof rawRef !== 'string') {
    return undefined;
  }
  const trimmed = rawRef.trim();
  if (!trimmed) {
    return undefined;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return undefined;
    }
    if (parsed.username || parsed.password) {
      return undefined;
    }
    return parsed.toString();
  } catch {
    return undefined;
  }
}

function getHeaderSingle(
  value: string | string[] | undefined,
): string | undefined {
  if (Array.isArray(value)) {
    return value[0];
  }
  return value;
}

function extractMimeType(contentTypeHeader: string | string[] | undefined): string {
  const raw = getHeaderSingle(contentTypeHeader);
  if (!raw) return '';
  return raw.split(';')[0]?.trim().toLowerCase() ?? '';
}

function isRejectedMimeType(mimeType: string): boolean {
  if (!mimeType) return false;
  return REJECTED_MIME_PREFIXES.some((prefix) => mimeType.startsWith(prefix));
}

function isPlaylistPath(finalUrl: string): boolean {
  try {
    const pathname = new URL(finalUrl).pathname.toLowerCase();
    return pathname.endsWith('.m3u8') || pathname.endsWith('.m3u');
  } catch {
    return false;
  }
}

function isMediaSegmentPath(finalUrl: string): boolean {
  try {
    const pathname = new URL(finalUrl).pathname.toLowerCase();
    return (
      pathname.endsWith('.ts') ||
      pathname.endsWith('.m4s') ||
      pathname.endsWith('.mp4') ||
      pathname.endsWith('.m4a') ||
      pathname.endsWith('.aac') ||
      pathname.endsWith('.mp3') ||
      pathname.endsWith('.vtt') ||
      pathname.endsWith('.key')
    );
  } catch {
    return false;
  }
}

function shouldInspectLeadingBytes(finalUrl: string, mimeType: string): boolean {
  if (isPlaylistPath(finalUrl)) return true;
  if (mimeType.includes('mpegurl')) return true;
  if (isMediaSegmentPath(finalUrl)) return false;
  if (!mimeType) return true;
  if (mimeType.startsWith('text/')) return true;
  if (mimeType === 'application/octet-stream') return true;
  return false;
}

function looksLikeMarkupOrJson(text: string): boolean {
  const trimmed = text.replace(/^\uFEFF/, '').trimStart().toLowerCase();
  return (
    trimmed.startsWith('<!doctype') ||
    trimmed.startsWith('<html') ||
    trimmed.startsWith('<?xml') ||
    trimmed.startsWith('{')
  );
}

function isHlsPlaylistCandidate(
  finalUrl: string,
  mimeType: string,
  leadText: string,
): boolean {
  if (isPlaylistPath(finalUrl)) {
    return true;
  }
  if (mimeType.includes('mpegurl')) {
    return true;
  }
  const canSniffExtM3u =
    mimeType === '' ||
    mimeType === 'text/plain' ||
    mimeType === 'application/octet-stream';
  if (canSniffExtM3u) {
    const normalizedLead = leadText.replace(/^\uFEFF/, '').trimStart();
    if (normalizedLead.startsWith('#EXTM3U')) {
      return true;
    }
  }
  return false;
}

function buildProxiedUrl(
  targetUrl: string,
  ua?: string,
  ref?: string,
): string {
  let out = `/api/proxy?url=${encodeURIComponent(targetUrl)}`;
  if (ua) {
    out += `&ua=${encodeURIComponent(ua)}`;
  }
  if (ref) {
    out += `&ref=${encodeURIComponent(ref)}`;
  }
  return out;
}

function resolveAndProxyUri(
  rawUri: string,
  baseUrl: string,
  ua?: string,
  ref?: string,
): string {
  const trimmed = rawUri.trim();
  if (!trimmed) {
    return rawUri;
  }
  try {
    const resolved = new URL(trimmed, baseUrl);
    if (resolved.protocol === 'http:' || resolved.protocol === 'https:') {
      return buildProxiedUrl(resolved.toString(), ua, ref);
    }
  } catch {
    // Keep non-URL values untouched
  }
  return rawUri;
}

export function rewriteHlsPlaylist(
  content: string,
  baseUrl: string,
  ua?: string,
  ref?: string,
): string {
  const lines = content.split(/\r?\n/);
  const rewritten = lines.map((line) => {
    const trimmed = line.trim();
    if (!trimmed) {
      return line;
    }

    if (trimmed.startsWith('#')) {
      if (/^#EXT-X-/i.test(trimmed) && /\bURI="/i.test(trimmed)) {
        return line.replace(/\bURI="([^"]*)"/gi, (_match, uriValue: string) => {
          if (!uriValue.trim()) {
            return 'URI=""';
          }
          const proxied = resolveAndProxyUri(uriValue, baseUrl, ua, ref);
          return `URI="${proxied}"`;
        });
      }
      return line;
    }

    return resolveAndProxyUri(trimmed, baseUrl, ua, ref);
  });

  return rewritten.join('\n');
}

function forwardStreamHeaders(
  res: Response,
  upstreamHeaders: Record<string, string | string[] | undefined>,
): void {
  const copyHeaders = [
    'content-type',
    'content-length',
    'content-range',
    'accept-ranges',
    'cache-control',
    'etag',
  ] as const;

  for (const headerName of copyHeaders) {
    const val = getHeaderSingle(upstreamHeaders[headerName]);
    if (val !== undefined) {
      res.setHeader(headerName, val);
    }
  }
}

export function createProxyRouter(options: ProxyRouterOptions = {}): Router {
  const router = Router();
  const timeoutMs = options.proxyTimeoutMs ?? 10_000;

  router.options('/proxy', (_req, res) => {
    applyCorsHeaders(res);
    res.status(204).end();
  });

  const handleProxyRequest = async (
    req: import('express').Request,
    res: Response,
    method: 'GET' | 'HEAD',
  ) => {
    applyCorsHeaders(res);

    const rawUrl =
      typeof req.query.url === 'string' ? req.query.url.trim() : '';

    if (!rawUrl) {
      sendProxyError(res, 400, {
        error: {
          code: 'MISSING_URL',
          message: 'Missing required "url" query parameter.',
        },
      });
      return;
    }

    const ua = sanitizeUserAgent(req.query.ua);
    const ref = sanitizeReferer(req.query.ref);

    const forwardHeaders: Record<string, string> = {};
    if (ua) {
      forwardHeaders['User-Agent'] = ua;
    }
    if (ref) {
      forwardHeaders['Referer'] = ref;
    }
    if (
      method === 'GET' &&
      typeof req.headers.range === 'string' &&
      req.headers.range.trim()
    ) {
      forwardHeaders['Range'] = req.headers.range.trim();
    }

    const startedAt = Date.now();
    const requestAbortController = new AbortController();
    let upstreamAbort: (() => void) | null = null;

    const onClientClose = () => {
      if (!res.writableFinished) {
        requestAbortController.abort();
        upstreamAbort?.();
      }
    };
    res.on('close', onClientClose);

    try {
      const upstream = await safeFetch(rawUrl, {
        method,
        headers: forwardHeaders,
        timeoutMs,
        ssrfPolicy: options.ssrfPolicy,
        signal: requestAbortController.signal,
      });
      upstreamAbort = upstream.abort;

      if (upstream.status >= 400) {
        upstream.abort();
        sendProxyError(res, 502, {
          error: {
            code: 'UPSTREAM_HTTP_ERROR',
            message: `Upstream server returned HTTP ${upstream.status}.`,
            upstreamStatus: upstream.status,
          },
        });
        return;
      }

      const mimeType = extractMimeType(upstream.headers['content-type']);
      if (isRejectedMimeType(mimeType)) {
        upstream.abort();
        sendProxyError(res, 502, {
          error: {
            code: 'INVALID_STREAM_CONTENT',
            message: `Upstream returned unsupported content type "${mimeType}".`,
          },
        });
        return;
      }

      if (method === 'HEAD') {
        forwardStreamHeaders(res, upstream.headers);
        upstream.abort();
        res.status(upstream.status).end();
        return;
      }

      const bodyStream = upstream.bodyStream;
      if (!bodyStream) {
        forwardStreamHeaders(res, upstream.headers);
        res.status(upstream.status).end();
        return;
      }

      if (!shouldInspectLeadingBytes(upstream.finalUrl, mimeType)) {
        forwardStreamHeaders(res, upstream.headers);
        res.status(upstream.status);
        await new Promise<void>((resolve) => {
          const finish = () => {
            res.removeListener('close', finish);
            resolve();
          };
          res.on('close', finish);
          bodyStream.on('error', () => {
            if (!res.headersSent) {
              sendProxyError(res, 502, {
                error: {
                  code: 'UPSTREAM_NETWORK_ERROR',
                  message: 'Upstream stream failed mid-transfer.',
                },
              });
            } else {
              res.destroy();
            }
            finish();
          });
          res.on('finish', finish);
          bodyStream.pipe(res);
        });
        return;
      }

      const remainingTimeoutMs = Math.max(
        500,
        timeoutMs - (Date.now() - startedAt),
      );

      await new Promise<void>((resolve) => {
        type Mode = 'peeking' | 'playlist' | 'streaming' | 'done';
        let mode: Mode = 'peeking';
        const chunks: Buffer[] = [];
        let totalBytes = 0;

        const finish = () => {
          if (mode === 'done') return;
          mode = 'done';
          clearTimeout(timer);
          bodyStream.removeListener('data', onData);
          bodyStream.removeListener('end', onEnd);
          bodyStream.removeListener('error', onError);
          res.removeListener('close', onResClose);
          resolve();
        };

        const onResClose = () => {
          if (!res.writableFinished) {
            upstream.abort();
          }
          finish();
        };
        res.on('close', onResClose);

        const timer = setTimeout(() => {
          if (mode === 'done') return;
          upstream.abort();
          if (!res.headersSent) {
            sendProxyError(res, 504, {
              error: {
                code: 'UPSTREAM_TIMEOUT',
                message: 'Timed out while reading upstream stream.',
              },
            });
          } else {
            res.destroy();
          }
          finish();
        }, remainingTimeoutMs);

        const decideFromBuffer = (combined: Buffer, isEnd: boolean) => {
          const leadSample = combined
            .subarray(0, Math.min(combined.length, LEAD_PEEK_BYTES))
            .toString('utf8');

          if (looksLikeMarkupOrJson(leadSample)) {
            upstream.abort();
            sendProxyError(res, 502, {
              error: {
                code: 'INVALID_STREAM_CONTENT',
                message:
                  'Upstream returned HTML, XML, or JSON instead of a valid stream.',
              },
            });
            finish();
            return;
          }

          if (isHlsPlaylistCandidate(upstream.finalUrl, mimeType, leadSample)) {
            const contentLengthRaw = getHeaderSingle(
              upstream.headers['content-length'],
            );
            if (contentLengthRaw) {
              const declaredBytes = Number(contentLengthRaw);
              if (
                Number.isFinite(declaredBytes) &&
                declaredBytes > MAX_PLAYLIST_BYTES
              ) {
                upstream.abort();
                sendProxyError(res, 502, {
                  error: {
                    code: 'PAYLOAD_TOO_LARGE',
                    message: 'HLS playlist exceeds the 5 MB maximum size limit.',
                  },
                });
                finish();
                return;
              }
            }

            if (totalBytes > MAX_PLAYLIST_BYTES) {
              upstream.abort();
              sendProxyError(res, 502, {
                error: {
                  code: 'PAYLOAD_TOO_LARGE',
                  message: 'HLS playlist exceeds the 5 MB maximum size limit.',
                },
              });
              finish();
              return;
            }

            mode = 'playlist';
            if (isEnd) {
              finalizePlaylist(combined);
            }
            return;
          }

          // Confirmed media segment / WebVTT / binary stream
          mode = 'streaming';
          clearTimeout(timer);
          forwardStreamHeaders(res, upstream.headers);
          res.status(upstream.status);

          if (combined.length > 0) {
            res.write(combined);
          }

          if (isEnd) {
            res.end();
            finish();
            return;
          }

          bodyStream.removeListener('data', onData);
          bodyStream.removeListener('end', onEnd);
          res.on('finish', finish);
          bodyStream.pipe(res);
        };

        const finalizePlaylist = (fullBuffer: Buffer) => {
          const playlistText = fullBuffer.toString('utf8');
          if (looksLikeMarkupOrJson(playlistText)) {
            sendProxyError(res, 502, {
              error: {
                code: 'INVALID_STREAM_CONTENT',
                message:
                  'Upstream returned HTML, XML, or JSON instead of an HLS playlist.',
              },
            });
            finish();
            return;
          }

          const rewritten = rewriteHlsPlaylist(
            playlistText,
            upstream.finalUrl,
            ua,
            ref,
          );

          res.setHeader(
            'Content-Type',
            'application/vnd.apple.mpegurl; charset=utf-8',
          );
          res.setHeader('Cache-Control', 'no-store');
          res.status(200).send(rewritten);
          finish();
        };

        const onData = (chunk: Buffer | string) => {
          if (mode === 'done' || mode === 'streaming') return;
          const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
          if (buf.length === 0) return;

          chunks.push(buf);
          totalBytes += buf.length;

          if (mode === 'playlist') {
            if (totalBytes > MAX_PLAYLIST_BYTES) {
              upstream.abort();
              sendProxyError(res, 502, {
                error: {
                  code: 'PAYLOAD_TOO_LARGE',
                  message: 'HLS playlist exceeds the 5 MB maximum size limit.',
                },
              });
              finish();
            }
            return;
          }

          const combined = Buffer.concat(chunks);
          const sample = combined
            .subarray(0, Math.min(combined.length, LEAD_PEEK_BYTES))
            .toString('utf8');
          const trimmedSample = sample.replace(/^\uFEFF/, '').trimStart();

          const couldStillBePrefix =
            trimmedSample.length < 16 &&
            (trimmedSample.length === 0 ||
              trimmedSample.startsWith('<') ||
              trimmedSample.startsWith('{') ||
              trimmedSample.startsWith('#'));

          if (
            looksLikeMarkupOrJson(sample) ||
            !couldStillBePrefix ||
            totalBytes >= 64
          ) {
            decideFromBuffer(combined, false);
          }
        };

        const onEnd = () => {
          if (mode === 'done' || mode === 'streaming') return;
          const combined = Buffer.concat(chunks);
          if (mode === 'peeking') {
            decideFromBuffer(combined, true);
          } else if (mode === 'playlist') {
            finalizePlaylist(combined);
          }
        };

        const onError = (err: Error) => {
          if (mode === 'done') return;
          if (!res.headersSent) {
            sendProxyError(res, 502, {
              error: {
                code: 'UPSTREAM_NETWORK_ERROR',
                message: `Upstream stream error: ${err.message}`,
              },
            });
          } else {
            res.destroy();
          }
          finish();
        };

        bodyStream.on('data', onData);
        bodyStream.on('end', onEnd);
        bodyStream.on('error', onError);
      });
    } catch (err) {
      upstreamAbort?.();
      if (res.writableFinished || res.destroyed) {
        return;
      }
      if (err instanceof SsrfError) {
        sendProxyError(res, err.statusCode, err.toProxyErrorBody());
        return;
      }
      const message =
        err instanceof Error ? err.message : 'Upstream proxy request failed.';
      sendProxyError(res, 502, {
        error: {
          code: 'UPSTREAM_NETWORK_ERROR',
          message,
        },
      });
    } finally {
      res.removeListener('close', onClientClose);
    }
  };

  router.head('/proxy', (req, res) => {
    void handleProxyRequest(req, res, 'HEAD');
  });

  router.get('/proxy', (req, res) => {
    void handleProxyRequest(req, res, 'GET');
  });

  return router;
}
