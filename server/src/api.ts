import express, { type NextFunction, type Request, type Response, type Router } from 'express';
import {
  DEFAULT_GAME_DURATION_MS,
  DEFAULT_GAME_MODE,
  isValidDuration,
  isValidGameMode,
} from '../../shared/src/rules.js';
import type { ChallengeService } from './challenges.js';
import { sanitizeId, sanitizeName, sanitizePath } from './sanitize.js';

/**
 * HTTP API for challenges. Plain request/response rather than the WebSocket:
 * nobody else is in the round to hear about it, and a request is a natural fit
 * for a server that may have been asleep until this very call woke it.
 *
 * The caller identifies themselves with an X-Player-Id header - a random id
 * the browser keeps in localStorage. It is a header rather than part of the
 * URL so it stays out of links, history and access logs.
 */

const CREATE_LIMIT = 30;
const CREATE_WINDOW_MS = 10 * 60 * 1000;

type Handler = (req: Request, res: Response) => Promise<void>;

/** Express 4 does not catch a rejected async handler on its own. */
function route(handler: Handler) {
  return (req: Request, res: Response, next: NextFunction) => {
    handler(req, res).catch(next);
  };
}

function playerIdOf(req: Request): string | null {
  return sanitizeId(req.header('x-player-id'));
}

/**
 * `ready` resolves once the store can be used and rejects while it cannot, so
 * a database that is down costs challenges a 503 rather than the whole server.
 */
export function createApiRouter(challenges: ChallengeService, ready: () => Promise<void>): Router {
  const router = express.Router();
  router.use(express.json({ limit: '4kb' }));
  router.use((_req, res, next) => {
    ready().then(
      () => next(),
      (error) => {
        console.error('Challenge storage is unavailable:', error instanceof Error ? error.message : error);
        res.status(503).json({ error: 'Challenges are unavailable right now. Try again shortly.' });
      }
    );
  });

  // Creating a challenge writes a row for anyone who asks, so cap how fast
  // one address can do it. Everything else needs an existing challenge id.
  const created = new Map<string, { windowStart: number; count: number }>();
  const mayCreate = (key: string): boolean => {
    const now = Date.now();
    if (created.size > 10_000) created.clear();
    const entry = created.get(key);
    if (!entry || now - entry.windowStart >= CREATE_WINDOW_MS) {
      created.set(key, { windowStart: now, count: 1 });
      return true;
    }
    return ++entry.count <= CREATE_LIMIT;
  };

  router.post(
    '/challenges',
    route(async (req, res) => {
      if (!mayCreate(req.ip ?? 'unknown')) {
        res.status(429).json({ error: 'Too many new challenges. Try again in a few minutes.' });
        return;
      }
      // An invalid or tampered setting falls back to the default, as in a live room.
      const durationMs =
        typeof req.body?.durationMs === 'number' && isValidDuration(req.body.durationMs)
          ? req.body.durationMs
          : DEFAULT_GAME_DURATION_MS;
      const mode = isValidGameMode(req.body?.mode) ? req.body.mode : DEFAULT_GAME_MODE;

      const challenge = await challenges.create(durationMs, mode);
      res.status(201).json({ id: challenge.id });
    })
  );

  router.get(
    '/challenges/:id',
    route(async (req, res) => {
      const view = await challenges.view(req.params.id.slice(0, 16), playerIdOf(req));
      if (!view) {
        res.status(404).json({ error: 'That challenge does not exist.' });
        return;
      }
      res.json(view);
    })
  );

  router.post(
    '/challenges/:id/start',
    route(async (req, res) => {
      const playerId = playerIdOf(req);
      if (!playerId) {
        res.status(400).json({ error: 'Invalid player id.' });
        return;
      }
      const result = await challenges.start(
        req.params.id.slice(0, 16),
        playerId,
        sanitizeName(req.body?.playerName)
      );
      if (!result.ok) {
        if (result.error === 'full') res.status(409).json({ error: 'That challenge is full.' });
        else res.status(404).json({ error: 'That challenge does not exist.' });
        return;
      }
      res.json(result.view);
    })
  );

  router.post(
    '/challenges/:id/words',
    route(async (req, res) => {
      const playerId = playerIdOf(req);
      const path = sanitizePath(req.body?.path);
      const word = req.body?.word;
      if (!playerId || !path || typeof word !== 'string' || word.length > 32) {
        res.status(400).json({ error: 'Malformed word.' });
        return;
      }
      const result = await challenges.submit(req.params.id.slice(0, 16), playerId, word, path);
      if (!result) {
        res.status(404).json({ error: 'That challenge does not exist.' });
        return;
      }
      res.json(result);
    })
  );

  router.use((_req, res) => {
    res.status(404).json({ error: 'Not found.' });
  });

  router.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    // A body that is not valid JSON, or too large, is the caller's mistake.
    const status = (error as { status?: number } | null)?.status;
    if (typeof status === 'number' && status >= 400 && status < 500) {
      res.status(status).json({ error: 'Malformed request.' });
      return;
    }
    console.error('API error:', error);
    res.status(500).json({ error: 'Something went wrong. Try again.' });
  });

  return router;
}
