import type {
  ChallengeView,
  ChallengeWordResponse,
  GameMode,
  Path,
} from '../../../shared/src/protocol';
import { readPlayerName } from './GameProvider';

/**
 * Client side of challenges - see server/src/api.ts. Plain fetches; the
 * WebSocket is not involved.
 */

// The keys predate the "challenge" name; renaming them would orphan anyone mid-game.
const PLAYER_ID_KEY = 'boggle.async.playerId';
const PLAYER_NAME_KEY = 'boggle.async.playerName';

/**
 * Unlike a live room's per-tab identity, this one lives in localStorage: a
 * challenge is picked up again hours or days later, in a new tab, and the
 * server has to recognise the same player to show them their own results.
 */
function challengePlayerId(): string {
  const existing = localStorage.getItem(PLAYER_ID_KEY);
  if (existing) return existing;
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  const id = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  localStorage.setItem(PLAYER_ID_KEY, id);
  return id;
}

/** The name last used for a challenge, falling back to this tab's live-room name. */
export function readChallengeName(): string {
  return localStorage.getItem(PLAYER_NAME_KEY) ?? readPlayerName();
}

export function writeChallengeName(name: string): void {
  localStorage.setItem(PLAYER_NAME_KEY, name);
}

/** A failed call, carrying the server's own wording where it gave any. */
export class ApiError extends Error {
  constructor(
    message: string,
    public status: number
  ) {
    super(message);
  }
}

async function call<T>(path: string, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        'X-Player-Id': challengePlayerId(),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError('Could not reach the server. Check your connection and try again.', 0);
  }

  const data = await response.json().catch(() => null);
  if (!response.ok) {
    throw new ApiError(data?.error ?? 'Something went wrong. Try again.', response.status);
  }
  return data as T;
}

export function createChallenge(durationMs: number, mode: GameMode): Promise<{ id: string }> {
  return call('/challenges', { durationMs, mode });
}

export function fetchChallenge(id: string): Promise<ChallengeView> {
  return call(`/challenges/${encodeURIComponent(id)}`);
}

export function startChallenge(id: string, playerName: string): Promise<ChallengeView> {
  return call(`/challenges/${encodeURIComponent(id)}/start`, { playerName });
}

export function submitChallengeWord(
  id: string,
  word: string,
  path: Path
): Promise<ChallengeWordResponse> {
  return call(`/challenges/${encodeURIComponent(id)}/words`, { word, path });
}
