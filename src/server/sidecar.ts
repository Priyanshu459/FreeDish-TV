import type { AddressInfo } from 'node:net';
import { createApp } from './app.js';

const HOST = '127.0.0.1';
const rawPort = process.env.PORT;
const parsedPort =
  rawPort !== undefined && rawPort !== '' ? Number(rawPort) : 0;
const PORT = Number.isInteger(parsedPort) && parsedPort >= 0 ? parsedPort : 0;

const app = createApp({
  disableLiveFetch: process.env.DISABLE_LIVE_FETCH === '1',
  serveStatic: false,
  sidecarToken: process.env.FREEDISH_SIDECAR_TOKEN,
});

const server = app.listen(PORT, HOST, () => {
  const addr = server.address() as AddressInfo;
  const payload = {
    host: HOST,
    port: addr.port,
    url: `http://${HOST}:${addr.port}`,
  };
  process.stdout.write(`FREEDISH_SIDECAR_READY ${JSON.stringify(payload)}\n`);
});

server.on('error', (err) => {
  console.error('FreeDish sidecar server error:', err);
  process.exit(1);
});

let shuttingDown = false;

const shutdown = () => {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;

  const forceExitTimer = setTimeout(() => {
    process.exit(0);
  }, 500);
  forceExitTimer.unref();

  server.closeAllConnections?.();
  server.close(() => {
    clearTimeout(forceExitTimer);
    process.exit(0);
  });
};

process.stdin.resume();
process.stdin.on('end', shutdown);
process.stdin.on('close', shutdown);
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
