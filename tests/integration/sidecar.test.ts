import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/server/app.js';
import type { CatalogResponse, ProxyErrorBody } from '../../src/shared/types.js';

interface SidecarReadyPayload {
  host: string;
  port: number;
  url: string;
}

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

async function occupyPort4170IfFree(): Promise<(() => Promise<void>) | null> {
  return new Promise((resolve, reject) => {
    const blocker = net.createServer();
    blocker.once('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'EADDRINUSE') {
        resolve(null);
        return;
      }
      reject(err);
    });
    blocker.listen(4170, '127.0.0.1', () => {
      resolve(
        () =>
          new Promise<void>((resClose) => {
            blocker.close(() => resClose());
          }),
      );
    });
  });
}

function waitForSidecarReady(
  child: ChildProcess,
  timeoutMs = 15_000,
): Promise<SidecarReadyPayload> {
  return new Promise((resolve, reject) => {
    let stdoutBuf = '';
    let stderrBuf = '';
    let settled = false;

    const cleanup = () => {
      clearTimeout(timer);
      child.stdout?.off('data', onStdout);
      child.stderr?.off('data', onStderr);
      child.off('exit', onExit);
      child.off('error', onError);
    };

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const timer = setTimeout(() => {
      fail(
        new Error(
          `Timed out waiting for FREEDISH_SIDECAR_READY.\nstdout: ${stdoutBuf}\nstderr: ${stderrBuf}`,
        ),
      );
    }, timeoutMs);

    const onStdout = (chunk: Buffer | string) => {
      stdoutBuf += chunk.toString();
      const lines = stdoutBuf.split(/\r?\n/);
      for (const line of lines) {
        if (line.startsWith('FREEDISH_SIDECAR_READY ')) {
          const jsonPart = line.slice('FREEDISH_SIDECAR_READY '.length).trim();
          try {
            const parsed = JSON.parse(jsonPart) as SidecarReadyPayload;
            if (!settled) {
              settled = true;
              cleanup();
              resolve(parsed);
            }
            return;
          } catch (err) {
            fail(
              new Error(
                `Invalid FREEDISH_SIDECAR_READY JSON "${jsonPart}": ${String(err)}`,
              ),
            );
            return;
          }
        }
      }
    };

    const onStderr = (chunk: Buffer | string) => {
      stderrBuf += chunk.toString();
    };

    const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
      fail(
        new Error(
          `Sidecar exited before ready (code=${code}, signal=${signal}).\nstdout: ${stdoutBuf}\nstderr: ${stderrBuf}`,
        ),
      );
    };

    const onError = (err: Error) => {
      fail(err);
    };

    child.stdout?.on('data', onStdout);
    child.stderr?.on('data', onStderr);
    child.once('exit', onExit);
    child.once('error', onError);
  });
}

function waitForExit(
  child: ChildProcess,
  timeoutMs = 5_000,
): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
  return new Promise((resolve, reject) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve({ code: child.exitCode, signal: child.signalCode });
      return;
    }

    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('Timed out waiting for sidecar process to exit.'));
    }, timeoutMs);

    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal });
    });
  });
}

function verifyPortIsFree(port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', (err) => reject(err));
    probe.listen(port, '127.0.0.1', () => {
      probe.close(() => resolve());
    });
  });
}

function spawnTsSidecar(extraEnv: Record<string, string | undefined> = {}): ChildProcess {
  const tsxCli = path.resolve(process.cwd(), 'node_modules', 'tsx', 'dist', 'cli.mjs');
  const sidecarEntry = path.resolve(process.cwd(), 'src', 'server', 'sidecar.ts');
  const env: NodeJS.ProcessEnv = { ...process.env, ...extraEnv };
  delete env.PORT;
  return spawn(process.execPath, [tsxCli, sidecarEntry], {
    cwd: process.cwd(),
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

describe('Sidecar entrypoint, Tauri CORS, & Node SEA binary', () => {
  let corsServer: RunningServer;

  beforeAll(async () => {
    corsServer = await startHttpServer(
      createApp({ disableLiveFetch: true, serveStatic: false }),
    );
  });

  afterAll(async () => {
    await corsServer.close();
  });

  it('binds dynamically to 127.0.0.1:0 when port 4170 is occupied, supports DISABLE_LIVE_FETCH=1, and disables static serving', async () => {
    const release4170 = await occupyPort4170IfFree();
    const child = spawnTsSidecar({ DISABLE_LIVE_FETCH: '1' });

    try {
      const ready = await waitForSidecarReady(child);
      expect(ready.host).toBe('127.0.0.1');
      expect(ready.port).toBeGreaterThan(0);
      expect(ready.port).not.toBe(4170);
      expect(ready.url).toBe(`http://127.0.0.1:${ready.port}`);

      const healthRes = await fetch(`${ready.url}/api/health`);
      expect(healthRes.status).toBe(200);
      expect(await healthRes.json()).toEqual({ ok: true });

      const catalogRes = await fetch(`${ready.url}/api/catalog`);
      expect(catalogRes.status).toBe(200);
      const catalog = (await catalogRes.json()) as CatalogResponse;
      expect(catalog.meta.usedFallback).toBe(true);
      expect(catalog.channels.length).toBeGreaterThanOrEqual(20);

      const rootRes = await fetch(`${ready.url}/`);
      expect(rootRes.status).toBe(404);
    } finally {
      child.stdin?.end();
      await waitForExit(child).catch(() => {});
      if (release4170) {
        await release4170();
      }
    }
  });

  it.each([
    'http://tauri.localhost',
    'https://tauri.localhost',
    'tauri://localhost',
    'http://localhost:5173',
    'http://127.0.0.1:12345',
  ])(
    'allows trusted origin %s with CORS and PNA preflight on /api/health, /api/catalog, /api/playlists/fetch',
    async (origin) => {
      for (const route of ['/api/health', '/api/catalog', '/api/playlists/fetch']) {
        const preflight = await fetch(`${corsServer.baseUrl}${route}`, {
          method: 'OPTIONS',
          headers: {
            Origin: origin,
            'Access-Control-Request-Private-Network': 'true',
          },
        });
        expect(preflight.status).toBe(204);
        expect(preflight.headers.get('access-control-allow-origin')).toBe(origin);
        expect(preflight.headers.get('vary')).toContain('Origin');
        expect(preflight.headers.get('access-control-allow-methods')).toContain('POST');
        expect(preflight.headers.get('access-control-allow-headers')).toContain('Content-Type');
        expect(preflight.headers.get('access-control-allow-headers')).toContain('Range');
        expect(preflight.headers.get('access-control-allow-private-network')).toBe('true');
      }

      const healthRes = await fetch(`${corsServer.baseUrl}/api/health`, {
        headers: { Origin: origin },
      });
      expect(healthRes.status).toBe(200);
      expect(healthRes.headers.get('access-control-allow-origin')).toBe(origin);
      expect(healthRes.headers.get('vary')).toContain('Origin');

      const catalogRes = await fetch(`${corsServer.baseUrl}/api/catalog`, {
        headers: { Origin: origin },
      });
      expect(catalogRes.status).toBe(200);
      expect(catalogRes.headers.get('access-control-allow-origin')).toBe(origin);
      expect(catalogRes.headers.get('vary')).toContain('Origin');

      const fetchRes = await fetch(`${corsServer.baseUrl}/api/playlists/fetch`, {
        method: 'POST',
        headers: {
          Origin: origin,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({}),
      });
      expect(fetchRes.status).toBe(400);
      expect(fetchRes.headers.get('access-control-allow-origin')).toBe(origin);
      expect(fetchRes.headers.get('vary')).toContain('Origin');
    },
  );

  it('omits Access-Control-Allow-Origin for untrusted origins on /api/health, /api/catalog, /api/playlists/fetch while preserving /api/proxy wildcard CORS', async () => {
    const evilOrigin = 'https://evil.example';

    for (const route of ['/api/health', '/api/catalog', '/api/playlists/fetch']) {
      const preflight = await fetch(`${corsServer.baseUrl}${route}`, {
        method: 'OPTIONS',
        headers: {
          Origin: evilOrigin,
          'Access-Control-Request-Private-Network': 'true',
        },
      });
      expect(preflight.headers.get('access-control-allow-origin')).toBeNull();
      expect(preflight.headers.get('access-control-allow-private-network')).toBeNull();
    }

    const catalogGet = await fetch(`${corsServer.baseUrl}/api/catalog`, {
      headers: { Origin: evilOrigin },
    });
    expect(catalogGet.status).toBe(200);
    expect(catalogGet.headers.get('access-control-allow-origin')).toBeNull();

    const fetchPost = await fetch(`${corsServer.baseUrl}/api/playlists/fetch`, {
      method: 'POST',
      headers: {
        Origin: evilOrigin,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({}),
    });
    expect(fetchPost.status).toBe(400);
    expect(fetchPost.headers.get('access-control-allow-origin')).toBeNull();

    // /api/proxy preserves Access-Control-Allow-Origin: *
    const trustedProxyPreflight = await fetch(`${corsServer.baseUrl}/api/proxy`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'http://tauri.localhost',
        'Access-Control-Request-Private-Network': 'true',
      },
    });
    expect(trustedProxyPreflight.status).toBe(204);
    expect(trustedProxyPreflight.headers.get('access-control-allow-origin')).toBe('*');
    expect(trustedProxyPreflight.headers.get('access-control-allow-private-network')).toBe('true');

    const untrustedProxyPreflight = await fetch(`${corsServer.baseUrl}/api/proxy`, {
      method: 'OPTIONS',
      headers: {
        Origin: evilOrigin,
        'Access-Control-Request-Private-Network': 'true',
      },
    });
    expect(untrustedProxyPreflight.status).toBe(204);
    expect(untrustedProxyPreflight.headers.get('access-control-allow-origin')).toBe('*');
    expect(untrustedProxyPreflight.headers.get('access-control-allow-private-network')).toBeNull();

    const proxyGet = await fetch(`${corsServer.baseUrl}/api/proxy`, {
      headers: { Origin: 'http://tauri.localhost' },
    });
    expect(proxyGet.status).toBe(400);
    expect(proxyGet.headers.get('access-control-allow-origin')).toBe('*');
  });

  it('exits cleanly with code 0 and releases its bound port when stdin closes (EOF)', async () => {
    const child = spawnTsSidecar({ DISABLE_LIVE_FETCH: '1' });

    const ready = await waitForSidecarReady(child);
    const healthRes = await fetch(`${ready.url}/api/health`);
    expect(healthRes.status).toBe(200);

    child.stdin?.end();
    const { code } = await waitForExit(child);
    expect(code).toBe(0);

    await verifyPortIsFree(ready.port);
  });

  it('runs the built Node SEA binary with PATH stripped of Node, serves /api/health and /api/catalog, and exits cleanly on stdin EOF', async () => {
    const seaBinaryPath = path.resolve(
      process.cwd(),
      'src-tauri',
      'binaries',
      'freedish-sidecar-x86_64-pc-windows-msvc.exe',
    );
    expect(fs.existsSync(seaBinaryPath)).toBe(true);

    const child = spawn(seaBinaryPath, [], {
      cwd: process.cwd(),
      env: {
        PATH: 'C:\\Windows\\System32',
        SystemRoot: process.env.SystemRoot ?? 'C:\\Windows',
        DISABLE_LIVE_FETCH: '1',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    try {
      const ready = await waitForSidecarReady(child);
      expect(ready.host).toBe('127.0.0.1');
      expect(ready.port).toBeGreaterThan(0);
      expect(ready.url).toBe(`http://127.0.0.1:${ready.port}`);

      const healthRes = await fetch(`${ready.url}/api/health`);
      expect(healthRes.status).toBe(200);
      expect(await healthRes.json()).toEqual({ ok: true });

      const catalogRes = await fetch(`${ready.url}/api/catalog`);
      expect(catalogRes.status).toBe(200);
      const catalog = (await catalogRes.json()) as CatalogResponse;
      expect(catalog.meta.usedFallback).toBe(true);
      expect(catalog.channels.length).toBeGreaterThanOrEqual(20);

      child.stdin?.end();
      const { code } = await waitForExit(child);
      expect(code).toBe(0);
      await verifyPortIsFree(ready.port);
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        child.stdin?.end();
        await waitForExit(child).catch(() => {});
      }
    }
  });

  it('rejects DNS-rebinding Host headers with 403 SSRF_BLOCKED on /api routes', async () => {
    const port = corsServer.port;
    const rawResponse = await new Promise<string>((resolve, reject) => {
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port,
          path: '/api/health',
          method: 'GET',
          headers: {
            Host: `evil.rebind.com:${port}`,
          },
        },
        (res) => {
          let data = '';
          res.setEncoding('utf8');
          res.on('data', (chunk) => {
            data += chunk;
          });
          res.on('end', () => resolve(`${res.statusCode}\n${data}`));
        },
      );
      req.on('error', reject);
      req.end();
    });

    const [statusLine, bodyText] = rawResponse.split('\n');
    expect(Number(statusLine)).toBe(403);
    const body = JSON.parse(bodyText) as ProxyErrorBody;
    expect(body.error.code).toBe('SSRF_BLOCKED');
  });

  it('enforces X-FreeDish-Token and restricts /api/proxy CORS when sidecarToken is configured', async () => {
    const secretToken = 'a'.repeat(64);
    const authedServer = await startHttpServer(
      createApp({
        disableLiveFetch: true,
        serveStatic: false,
        sidecarToken: secretToken,
      }),
    );

    try {
      // /api/health remains open without token for readiness checks
      const healthRes = await fetch(`${authedServer.baseUrl}/api/health`);
      expect(healthRes.status).toBe(200);

      // Missing, wrong, and different-length tokens are rejected with 401 INVALID_URL (no RangeError)
      for (const route of ['/api/catalog', '/api/proxy']) {
        for (const headers of [
          {} as Record<string, string>,
          { 'X-FreeDish-Token': 'short' },
          { 'X-FreeDish-Token': 'b'.repeat(64) },
        ]) {
          const res = await fetch(`${authedServer.baseUrl}${route}`, { headers });
          expect(res.status).toBe(401);
          const body = (await res.json()) as ProxyErrorBody;
          expect(body.error.code).toBe('INVALID_URL');
        }
      }

      // Valid token succeeds on /api/catalog and reaches /api/proxy handler
      const okCatalog = await fetch(`${authedServer.baseUrl}/api/catalog`, {
        headers: { 'X-FreeDish-Token': secretToken },
      });
      expect(okCatalog.status).toBe(200);

      const okProxyMissingUrl = await fetch(`${authedServer.baseUrl}/api/proxy`, {
        headers: {
          Origin: 'http://tauri.localhost',
          'X-FreeDish-Token': secretToken,
        },
      });
      expect(okProxyMissingUrl.status).toBe(400);
      expect(okProxyMissingUrl.headers.get('access-control-allow-origin')).toBe(
        'http://tauri.localhost',
      );
      expect(okProxyMissingUrl.headers.get('vary')).toContain('Origin');

      // /api/proxy preflight & response omit ACAO for untrusted origin and never emit '*'
      const trustedPreflight = await fetch(`${authedServer.baseUrl}/api/proxy`, {
        method: 'OPTIONS',
        headers: { Origin: 'http://tauri.localhost' },
      });
      expect(trustedPreflight.status).toBe(204);
      expect(trustedPreflight.headers.get('access-control-allow-origin')).toBe(
        'http://tauri.localhost',
      );
      expect(trustedPreflight.headers.get('vary')).toContain('Origin');
      expect(
        trustedPreflight.headers.get('access-control-allow-headers'),
      ).toContain('X-FreeDish-Token');

      const untrustedPreflight = await fetch(`${authedServer.baseUrl}/api/proxy`, {
        method: 'OPTIONS',
        headers: { Origin: 'https://evil.example' },
      });
      expect(untrustedPreflight.status).toBe(204);
      expect(
        untrustedPreflight.headers.get('access-control-allow-origin'),
      ).toBeNull();

      const untrustedProxy = await fetch(`${authedServer.baseUrl}/api/proxy`, {
        headers: {
          Origin: 'https://evil.example',
          'X-FreeDish-Token': secretToken,
        },
      });
      expect(untrustedProxy.status).toBe(400);
      expect(
        untrustedProxy.headers.get('access-control-allow-origin'),
      ).toBeNull();
    } finally {
      await authedServer.close();
    }
  });
});
