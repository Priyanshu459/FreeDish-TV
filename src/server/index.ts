import { createApp } from './app.js';

const HOST = process.env.HOST ?? '127.0.0.1';
const PORT = Number(process.env.PORT ?? 4170);

const app = createApp({
  disableLiveFetch: process.env.DISABLE_LIVE_FETCH === '1',
});

const server = app.listen(PORT, HOST, () => {
  console.log(`FreeDish & World FTA API listening on http://${HOST}:${PORT}`);
});

const shutdown = () => {
  server.close(() => {
    process.exit(0);
  });
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
