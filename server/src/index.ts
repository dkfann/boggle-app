import express from 'express';
import { createServer } from 'node:http';
import { WebSocketServer } from 'ws';
import { join } from 'node:path';
import { loadDictionary } from './dictionary.js';
import { setupWebSocket } from './ws.js';
import { roomCount } from './rooms.js';
import { createChallengeStore } from './challengeStore.js';
import { ChallengeService } from './challenges.js';
import { createApiRouter } from './api.js';

const PORT = Number(process.env.PORT ?? 3001);

// Load before accepting traffic: a round cannot start without the dictionary.
loadDictionary();

const app = express();
const server = createServer(app);

const wss = new WebSocketServer({
  server,
  path: '/ws',
  maxPayload: 4 * 1024, // no legitimate client message comes close
});
setupWebSocket(wss);

// Behind a host's proxy the socket address is the proxy's; this makes req.ip
// the caller's, which the API's rate limit keys on.
app.set('trust proxy', 1);

// Challenges are the only thing that needs storage. If the database is
// unreachable, live rooms must keep working, so a failed setup is retried on
// the next API call (at most every few seconds) instead of stopping the boot.
const challengeStore = createChallengeStore();
const STORE_RETRY_MS = 5_000;
let storeReady: Promise<void> | null = null;
let storeFailedAt = 0;
function ensureStore(): Promise<void> {
  if (storeReady) return storeReady;
  if (Date.now() - storeFailedAt < STORE_RETRY_MS) {
    return Promise.reject(new Error('storage setup failed moments ago'));
  }
  const attempt = challengeStore.init();
  storeReady = attempt;
  attempt.catch(() => {
    storeFailedAt = Date.now();
    storeReady = null;
  });
  return attempt;
}
ensureStore().catch((error) => {
  console.error('Challenge storage failed to start:', error instanceof Error ? error.message : error);
});

app.use('/api', createApiRouter(new ChallengeService(challengeStore), ensureStore));

app.get('/health', (_req, res) => {
  res.json({ ok: true, rooms: roomCount(), uptime: process.uptime() });
});

// In production the built client is served from this same origin, so the
// WebSocket needs no CORS handling and no separate host to configure.
// Resolved from the working directory (npm runs this with cwd=server/) so it
// holds for both `tsx src/index.ts` and the compiled dist/ layout.
const clientDist = process.env.CLIENT_DIST ?? join(process.cwd(), '..', 'client', 'dist');
app.use(express.static(clientDist, { maxAge: '1h', index: false }));
app.get('*', (_req, res) => {
  res.sendFile(join(clientDist, 'index.html'));
});

server.listen(PORT, () => {
  console.log(`Boggle server listening on http://localhost:${PORT}`);
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    console.log(`\n${signal} received, shutting down.`);
    wss.close();
    void challengeStore.close().catch(() => {});
    server.close(() => process.exit(0));
  });
}
