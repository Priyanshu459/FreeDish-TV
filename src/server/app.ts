import express, { type NextFunction, type Request, type Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatalogRouter } from './routes/catalog.js';
import { createProxyRouter } from './routes/proxy.js';
import type { SsrfPolicyOptions } from './security/ssrf.js';
import { CatalogService } from './services/catalogService.js';

export interface AppOptions {
  disableLiveFetch?: boolean;
  ssrfPolicy?: SsrfPolicyOptions;
  proxyTimeoutMs?: number;
  serveStatic?: boolean;
}

const TRUSTED_DESKTOP_ORIGIN_RE =
  /^(tauri:\/\/localhost|https?:\/\/(tauri\.localhost|localhost|127\.0\.0\.1)(:\d+)?)$/i;

function resolveClientDistDir(): string | null {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(currentDir, '../client'),
    path.resolve(process.cwd(), 'dist/client'),
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate, 'index.html'))) {
      return candidate;
    }
  }
  return null;
}

export function createApp(options: AppOptions = {}): express.Express {
  const app = express();
  app.disable('x-powered-by');

  const proxyTimeoutMs = options.proxyTimeoutMs ?? 10_000;
  const catalogService = new CatalogService({
    disableLiveFetch: options.disableLiveFetch,
    ssrfPolicy: options.ssrfPolicy,
  });

  app.use('/api', (req, res, next) => {
    const origin =
      typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
    const isTrustedOrigin =
      origin !== undefined && TRUSTED_DESKTOP_ORIGIN_RE.test(origin);

    if (
      isTrustedOrigin &&
      req.method === 'OPTIONS' &&
      req.headers['access-control-request-private-network'] === 'true'
    ) {
      res.setHeader('Access-Control-Allow-Private-Network', 'true');
    }

    const isProxyRoute =
      req.path === '/proxy' || req.path.startsWith('/proxy/');
    if (isProxyRoute) {
      next();
      return;
    }

    if (isTrustedOrigin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.vary('Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, HEAD, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Range');
      if (req.method === 'OPTIONS') {
        res.status(204).end();
        return;
      }
    }

    next();
  });

  app.use('/api', express.json({ limit: '64kb' }));

  app.use(
    '/api',
    (
      err: unknown,
      _req: Request,
      res: Response,
      next: NextFunction,
    ) => {
      if (
        err instanceof SyntaxError &&
        'status' in err &&
        (err as { status?: number }).status === 400
      ) {
        res.status(400).json({
          error: {
            code: 'INVALID_URL',
            message: 'Malformed JSON request body.',
          },
        });
        return;
      }
      next(err);
    },
  );

  app.get('/api/health', (_req, res) => {
    res.status(200).json({ ok: true });
  });

  app.use(
    '/api',
    createCatalogRouter({
      catalogService,
      ssrfPolicy: options.ssrfPolicy,
      proxyTimeoutMs,
    }),
  );

  app.use(
    '/api',
    createProxyRouter({
      ssrfPolicy: options.ssrfPolicy,
      proxyTimeoutMs,
    }),
  );

  app.use('/api', (_req, res) => {
    res.status(404).json({
      error: {
        code: 'INVALID_URL',
        message: 'API endpoint not found.',
      },
    });
  });

  if (options.serveStatic !== false) {
    const clientDistDir = resolveClientDistDir();
    if (clientDistDir) {
      const indexHtmlPath = path.join(clientDistDir, 'index.html');
      app.use(express.static(clientDistDir));
      app.get('*', (req, res, next) => {
        if (req.path.startsWith('/api')) {
          next();
          return;
        }
        res.sendFile(indexHtmlPath);
      });
    }
  }

  return app;
}
