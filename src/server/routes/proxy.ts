import { Router, type Request, type Response } from 'express';
import type { Readable } from 'node:stream';
import type { ProxyErrorBody } from '../../shared/types.js';
import {
  safeFetch,
  SsrfError,
  type SsrfPolicyOptions,
} from '../security/ssrf.js';

const MAX_PLAYLIST_BYTES = 5 * 1024 * 1024;
const MAX_REWRITTEN_PLAYLIST_BYTES = 16 * 1024 * 1024;
const MAX_USER_AGENT_LENGTH = 512;
const MAX_REFERER_LENGTH = 2048;
const LEAD_PEEK_BYTES = 4096;

const TRUSTED_DESKTOP_ORIGIN_RE =
  /^(tauri:\/\/localhost|https?:\/\/(tauri\.localhost|localhost|127\.0\.0\.1)(:\d+)?)$/i;

const VALID_RANGE_HEADER_RE =
  /^bytes=(?:\d+-\d*|-\d+)(?:,\s*(?:\d+-\d*|-\d+))*$/i;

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

export interface ProxyRouterOptions {
  ssrfPolicy?: SsrfPolicyOptions;
  proxyTimeoutMs?: number;
  sidecarToken?: string;
}

function applyCorsHeaders(
  req: Request,
  res: Response,
  sidecarToken?: string,
): void {
  if (sidecarToken) {
    const origin =
      typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
    if (origin && TRUSTED_DESKTOP_ORIGIN_RE.test(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
    }
    res.vary('Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Range, Content-Type, X-FreeDish-Token',
    );
  } else {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Range, Content-Type');
  }
  res.setHeader(
    'Access-Control-Expose-Headers',
    'Content-Length, Content-Range, Content-Type',
  );
}

function applyProxySecurityHeaders(res: Response): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  res.setHeader('X-Frame-Options', 'DENY');
}

function sendProxyError(
  req: Request,
  res: Response,
  statusCode: number,
  body: ProxyErrorBody,
  sidecarToken?: string,
): void {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  applyCorsHeaders(req, res, sidecarToken);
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
  clean = clean.trim().slice(0, MAX_USER_AGENT_LENGTH);
  return clean || undefined;
}

function sanitizeReferer(rawRef: unknown): string | undefined {
  if (typeof rawRef !== 'string') {
    return undefined;
  }
  const trimmed = rawRef.trim();
  if (!trimmed || trimmed.length > MAX_REFERER_LENGTH) {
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
    const normalized = parsed.toString();
    return normalized.length <= MAX_REFERER_LENGTH ? normalized : undefined;
  } catch {
    return undefined;
  }
}

function sanitizeRangeHeader(rawRange: unknown): string | undefined {
  if (typeof rawRange !== 'string') {
    return undefined;
  }
  const trimmed = rawRange.trim();
  if (!trimmed || trimmed.length > 256 || /[\r\n]/.test(trimmed)) {
    return undefined;
  }
  return VALID_RANGE_HEADER_RE.test(trimmed) ? trimmed : undefined;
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
    trimmed.startsWith('<svg') ||
    trimmed.startsWith('<script') ||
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
): string | null {
  const trimmed = rawUri.trim();
  if (!trimmed) {
    return null;
  }
  try {
    const resolved = new URL(trimmed, baseUrl);
    if (resolved.protocol === 'http:' || resolved.protocol === 'https:') {
      return buildProxiedUrl(resolved.toString(), ua, ref);
    }
  } catch {
    // Block malformed URIs
  }
  return null;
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
          return proxied === null ? 'URI=""' : `URI="${proxied}"`;
        });
      }
      return line;
    }

    const proxiedSegment = resolveAndProxyUri(trimmed, baseUrl, ua, ref);
    return proxiedSegment === null ? '# blocked-uri' : proxiedSegment;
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

  applyProxySecurityHeaders(res);
}

function pipeWithIdleTimeout(
  req: Request,
  res: Response,
  bodyStream: Readable,
  upstreamAbort: () => void,
  idleTimeoutMs: number,
  sidecarToken?: string,
): Promise<void> {
  return new Promise<void>((resolve) => {
    let finished = false;
    let streamEnded = false;
    let idleTimer: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      if (idleTimer !== null) {
        clearTimeout(idleTimer);
        idleTimer = null;
      }
      bodyStream.removeListener('data', resetIdleTimer);
      bodyStream.removeListener('end', onEnd);
      bodyStream.removeListener('close', onStreamClose);
      bodyStream.removeListener('error', onError);
      res.removeListener('close', onResClose);
      res.removeListener('finish', onFinish);
      res.removeListener('drain', resetIdleTimer);
    };

    const finish = () => {
      if (finished) return;
      finished = true;
      cleanup();
      resolve();
    };

    const resetIdleTimer = () => {
      if (finished) return;
      if (idleTimer !== null) {
        clearTimeout(idleTimer);
      }
      idleTimer = setTimeout(() => {
        if (finished) return;
        upstreamAbort();
        if (!res.headersSent) {
          sendProxyError(
            req,
            res,
            504,
            {
              error: {
                code: 'UPSTREAM_TIMEOUT',
                message: 'Timed out while streaming upstream media.',
              },
            },
            sidecarToken,
          );
        } else {
          res.destroy();
        }
        finish();
      }, idleTimeoutMs);
    };

    const onEnd = () => {
      streamEnded = true;
    };

    const onStreamClose = () => {
      if (!streamEnded && !finished) {
        if (!res.headersSent) {
          sendProxyError(
            req,
            res,
            502,
            {
              error: {
                code: 'UPSTREAM_NETWORK_ERROR',
                message: 'Upstream stream closed unexpectedly.',
              },
            },
            sidecarToken,
          );
        } else {
          res.destroy();
        }
        finish();
      }
    };

    const onResClose = () => {
      if (!res.writableFinished) {
        upstreamAbort();
      }
      finish();
    };

    const onFinish = () => {
      finish();
    };

    const onError = () => {
      if (!res.headersSent) {
        sendProxyError(
          req,
          res,
          502,
          {
            error: {
              code: 'UPSTREAM_NETWORK_ERROR',
              message: 'Upstream stream failed mid-transfer.',
            },
          },
          sidecarToken,
        );
      } else {
        res.destroy();
      }
      finish();
    };

    resetIdleTimer();
    bodyStream.on('data', resetIdleTimer);
    bodyStream.on('end', onEnd);
    bodyStream.on('close', onStreamClose);
    bodyStream.on('error', onError);
    res.on('close', onResClose);
    res.on('finish', onFinish);
    res.on('drain', resetIdleTimer);

    bodyStream.pipe(res);
  });
}

export function createProxyRouter(options: ProxyRouterOptions = {}): Router {
  const router = Router();
  const timeoutMs = options.proxyTimeoutMs ?? 10_000;
  const sidecarToken = options.sidecarToken;

  router.options('/proxy', (req, res) => {
    applyCorsHeaders(req, res, sidecarToken);
    res.status(204).end();
  });

  const handleProxyRequest = async (
    req: Request,
    res: Response,
    method: 'GET' | 'HEAD',
  ) => {
    applyCorsHeaders(req, res, sidecarToken);

    const rawUrl =
      typeof req.query.url === 'string' ? req.query.url.trim() : '';

    if (!rawUrl) {
      sendProxyError(
        req,
        res,
        400,
        {
          error: {
            code: 'MISSING_URL',
            message: 'Missing required "url" query parameter.',
          },
        },
        sidecarToken,
      );
      return;
    }

    const ua = sanitizeUserAgent(req.query.ua);
    const ref = sanitizeReferer(req.query.ref);
    const sanitizedRange =
      method === 'GET' ? sanitizeRangeHeader(req.headers.range) : undefined;

    const forwardHeaders: Record<string, string> = {};
    if (ua) {
      forwardHeaders['User-Agent'] = ua;
    }
    if (ref) {
      forwardHeaders['Referer'] = ref;
    }
    if (sanitizedRange) {
      forwardHeaders['Range'] = sanitizedRange;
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
        sendProxyError(
          req,
          res,
          502,
          {
            error: {
              code: 'UPSTREAM_HTTP_ERROR',
              message: `Upstream server returned HTTP ${upstream.status}.`,
              upstreamStatus: upstream.status,
            },
          },
          sidecarToken,
        );
        return;
      }

      const mimeType = extractMimeType(upstream.headers['content-type']);
      if (isRejectedMimeType(mimeType)) {
        upstream.abort();
        sendProxyError(
          req,
          res,
          502,
          {
            error: {
              code: 'INVALID_STREAM_CONTENT',
              message: `Upstream returned unsupported content type "${mimeType}".`,
            },
          },
          sidecarToken,
        );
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
        await pipeWithIdleTimeout(
          req,
          res,
          bodyStream,
          upstream.abort,
          timeoutMs,
          sidecarToken,
        );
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
            sendProxyError(
              req,
              res,
              504,
              {
                error: {
                  code: 'UPSTREAM_TIMEOUT',
                  message: 'Timed out while reading upstream stream.',
                },
              },
              sidecarToken,
            );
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
            sendProxyError(
              req,
              res,
              502,
              {
                error: {
                  code: 'INVALID_STREAM_CONTENT',
                  message:
                    'Upstream returned HTML, XML, SVG, script, or JSON instead of a valid stream.',
                },
              },
              sidecarToken,
            );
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
                sendProxyError(
                  req,
                  res,
                  502,
                  {
                    error: {
                      code: 'PAYLOAD_TOO_LARGE',
                      message: 'HLS playlist exceeds the 5 MB maximum size limit.',
                    },
                  },
                  sidecarToken,
                );
                finish();
                return;
              }
            }

            if (totalBytes > MAX_PLAYLIST_BYTES) {
              upstream.abort();
              sendProxyError(
                req,
                res,
                502,
                {
                  error: {
                    code: 'PAYLOAD_TOO_LARGE',
                    message: 'HLS playlist exceeds the 5 MB maximum size limit.',
                  },
                },
                sidecarToken,
              );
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
          bodyStream.removeListener('data', onData);
          bodyStream.removeListener('end', onEnd);
          bodyStream.removeListener('error', onError);
          res.removeListener('close', onResClose);

          forwardStreamHeaders(res, upstream.headers);
          res.status(upstream.status);

          if (combined.length > 0) {
            res.write(combined);
          }

          if (isEnd) {
            res.end();
            mode = 'done';
            resolve();
            return;
          }

          void pipeWithIdleTimeout(
            req,
            res,
            bodyStream,
            upstream.abort,
            timeoutMs,
            sidecarToken,
          ).then(() => {
            mode = 'done';
            resolve();
          });
        };

        const finalizePlaylist = (fullBuffer: Buffer) => {
          const playlistText = fullBuffer.toString('utf8');
          if (looksLikeMarkupOrJson(playlistText)) {
            sendProxyError(
              req,
              res,
              502,
              {
                error: {
                  code: 'INVALID_STREAM_CONTENT',
                  message:
                    'Upstream returned HTML, XML, SVG, script, or JSON instead of an HLS playlist.',
                },
              },
              sidecarToken,
            );
            finish();
            return;
          }

          const rewritten = rewriteHlsPlaylist(
            playlistText,
            upstream.finalUrl,
            ua,
            ref,
          );

          if (
            Buffer.byteLength(rewritten, 'utf8') > MAX_REWRITTEN_PLAYLIST_BYTES
          ) {
            sendProxyError(
              req,
              res,
              502,
              {
                error: {
                  code: 'PAYLOAD_TOO_LARGE',
                  message:
                    'Rewritten HLS playlist exceeds the 16 MB maximum size limit.',
                },
              },
              sidecarToken,
            );
            finish();
            return;
          }

          applyProxySecurityHeaders(res);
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
              sendProxyError(
                req,
                res,
                502,
                {
                  error: {
                    code: 'PAYLOAD_TOO_LARGE',
                    message: 'HLS playlist exceeds the 5 MB maximum size limit.',
                  },
                },
                sidecarToken,
              );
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
            sendProxyError(
              req,
              res,
              502,
              {
                error: {
                  code: 'UPSTREAM_NETWORK_ERROR',
                  message: `Upstream stream error: ${err.message}`,
                },
              },
              sidecarToken,
            );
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
        sendProxyError(
          req,
          res,
          err.statusCode,
          err.toProxyErrorBody(),
          sidecarToken,
        );
        return;
      }
      const message =
        err instanceof Error ? err.message : 'Upstream proxy request failed.';
      sendProxyError(
        req,
        res,
        502,
        {
          error: {
            code: 'UPSTREAM_NETWORK_ERROR',
            message,
          },
        },
        sidecarToken,
      );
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
