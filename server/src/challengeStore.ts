import pg from 'pg';
import type { Board, FoundWord, GameMode } from '../../shared/src/protocol.js';

/**
 * Where async challenges live. A challenge has to survive the server process -
 * the whole point is that the second player shows up hours later, long after a
 * free host has put the server to sleep - so this is the one part of the game
 * that is not just memory.
 *
 * Two implementations: Postgres when DATABASE_URL is set, and a plain in-memory
 * one for local development and tests, where nothing needs to outlive the run.
 */

export interface ChallengeRecord {
  id: string;
  board: Board;
  mode: GameMode;
  durationMs: number;
  createdAt: number;
}

export interface PlayRecord {
  /** Safe to show other players. */
  publicId: string;
  challengeId: string;
  /** The player's own secret id - never sent to anyone else. */
  playerId: string;
  playerName: string;
  /** When the board unlocks and when the clock runs out, in server time. */
  startsAt: number;
  endsAt: number;
  /** In the order they were found. */
  words: FoundWord[];
}

export type AddWordResult =
  | { ok: true; words: FoundWord[] }
  | { ok: false; reason: 'already-found' | 'not-playing' };

export interface ChallengeStore {
  /** Create whatever the store needs. Safe to run on every boot. */
  init(): Promise<void>;
  /** False if the id is already taken. */
  createChallenge(record: ChallengeRecord): Promise<boolean>;
  getChallenge(id: string): Promise<ChallengeRecord | null>;
  listPlays(challengeId: string): Promise<PlayRecord[]>;
  /**
   * Start a player's round, unless they already have one - a player gets
   * exactly one go at a board, so a second call hands back the first round
   * untouched. Null means the challenge already has `maxPlays` players.
   */
  createPlay(play: PlayRecord, maxPlays: number): Promise<PlayRecord | null>;
  /**
   * Append a word, but only while that player's clock is running and only if
   * they have not already found it. One atomic step, so two requests racing
   * each other cannot both land the same word or slip one in after time.
   */
  addWord(challengeId: string, playerId: string, found: FoundWord, now: number): Promise<AddWordResult>;
  close(): Promise<void>;
}

export class MemoryChallengeStore implements ChallengeStore {
  private challenges = new Map<string, ChallengeRecord>();
  private plays = new Map<string, PlayRecord[]>();

  async init(): Promise<void> {}

  async createChallenge(record: ChallengeRecord): Promise<boolean> {
    if (this.challenges.has(record.id)) return false;
    this.challenges.set(record.id, { ...record, board: [...record.board] });
    this.plays.set(record.id, []);
    return true;
  }

  async getChallenge(id: string): Promise<ChallengeRecord | null> {
    return this.challenges.get(id) ?? null;
  }

  async listPlays(challengeId: string): Promise<PlayRecord[]> {
    return (this.plays.get(challengeId) ?? []).map((play) => ({ ...play, words: [...play.words] }));
  }

  async createPlay(play: PlayRecord, maxPlays: number): Promise<PlayRecord | null> {
    const plays = this.plays.get(play.challengeId);
    if (!plays) return null;
    const existing = plays.find((entry) => entry.playerId === play.playerId);
    if (existing) return { ...existing, words: [...existing.words] };
    if (plays.length >= maxPlays) return null;
    plays.push({ ...play, words: [...play.words] });
    return play;
  }

  async addWord(
    challengeId: string,
    playerId: string,
    found: FoundWord,
    now: number
  ): Promise<AddWordResult> {
    const play = this.plays.get(challengeId)?.find((entry) => entry.playerId === playerId);
    if (!play || now < play.startsAt || now > play.endsAt) return { ok: false, reason: 'not-playing' };
    if (play.words.some((entry) => entry.word === found.word)) {
      return { ok: false, reason: 'already-found' };
    }
    play.words.push(found);
    return { ok: true, words: [...play.words] };
  }

  async close(): Promise<void> {}
}

interface PlayRow {
  id: string;
  challenge_id: string;
  player_id: string;
  player_name: string;
  starts_at: string;
  ends_at: string;
  words: FoundWord[];
}

function toPlay(row: PlayRow): PlayRecord {
  return {
    publicId: row.id,
    challengeId: row.challenge_id,
    playerId: row.player_id,
    playerName: row.player_name,
    // bigint columns arrive as strings; millisecond timestamps fit a double fine.
    startsAt: Number(row.starts_at),
    endsAt: Number(row.ends_at),
    words: row.words,
  };
}

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS challenges (
    id          text PRIMARY KEY,
    board       jsonb NOT NULL,
    mode        text NOT NULL,
    duration_ms integer NOT NULL,
    created_at  bigint NOT NULL
  );
  CREATE TABLE IF NOT EXISTS challenge_plays (
    id           text PRIMARY KEY,
    challenge_id text NOT NULL REFERENCES challenges(id) ON DELETE CASCADE,
    player_id    text NOT NULL,
    player_name  text NOT NULL,
    starts_at    bigint NOT NULL,
    ends_at      bigint NOT NULL,
    words        jsonb NOT NULL DEFAULT '[]'::jsonb,
    created_at   bigint NOT NULL,
    UNIQUE (challenge_id, player_id)
  );
`;

export class PostgresChallengeStore implements ChallengeStore {
  private pool: pg.Pool;

  constructor(connectionString: string) {
    // A handful of connections is plenty, and stays well inside a small
    // hosted database's connection limit.
    this.pool = new pg.Pool({ connectionString, max: 5 });
    // An idle client dropping (the database restarting, say) must not take
    // the whole server down with an unhandled 'error' event.
    this.pool.on('error', (error) => console.error('Postgres pool error:', error.message));
  }

  /**
   * Creates the tables if they are missing, so pointing DATABASE_URL at a
   * brand new, empty database is all the setup there is.
   */
  async init(): Promise<void> {
    await this.pool.query(SCHEMA);
  }

  async createChallenge(record: ChallengeRecord): Promise<boolean> {
    const result = await this.pool.query(
      `INSERT INTO challenges (id, board, mode, duration_ms, created_at)
       VALUES ($1, $2::jsonb, $3, $4, $5)
       ON CONFLICT (id) DO NOTHING`,
      [record.id, JSON.stringify(record.board), record.mode, record.durationMs, record.createdAt]
    );
    return result.rowCount === 1;
  }

  async getChallenge(id: string): Promise<ChallengeRecord | null> {
    const result = await this.pool.query(
      'SELECT id, board, mode, duration_ms, created_at FROM challenges WHERE id = $1',
      [id]
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      id: row.id,
      board: row.board,
      mode: row.mode,
      durationMs: row.duration_ms,
      createdAt: Number(row.created_at),
    };
  }

  async listPlays(challengeId: string): Promise<PlayRecord[]> {
    const result = await this.pool.query<PlayRow>(
      'SELECT * FROM challenge_plays WHERE challenge_id = $1 ORDER BY created_at, id',
      [challengeId]
    );
    return result.rows.map(toPlay);
  }

  async createPlay(play: PlayRecord, maxPlays: number): Promise<PlayRecord | null> {
    const inserted = await this.pool.query<PlayRow>(
      `INSERT INTO challenge_plays
         (id, challenge_id, player_id, player_name, starts_at, ends_at, created_at)
       SELECT $1, $2, $3, $4, $5, $6, $7
       WHERE (SELECT count(*) FROM challenge_plays WHERE challenge_id = $2) < $8
       ON CONFLICT (challenge_id, player_id) DO NOTHING
       RETURNING *`,
      [
        play.publicId,
        play.challengeId,
        play.playerId,
        play.playerName,
        play.startsAt,
        play.endsAt,
        Date.now(),
        maxPlays,
      ]
    );
    if (inserted.rows[0]) return toPlay(inserted.rows[0]);

    // Nothing inserted: either this player already has a round, or it is full.
    const existing = await this.pool.query<PlayRow>(
      'SELECT * FROM challenge_plays WHERE challenge_id = $1 AND player_id = $2',
      [play.challengeId, play.playerId]
    );
    return existing.rows[0] ? toPlay(existing.rows[0]) : null;
  }

  async addWord(
    challengeId: string,
    playerId: string,
    found: FoundWord,
    now: number
  ): Promise<AddWordResult> {
    // `@>` asks whether the array already holds an entry for this word, so the
    // clock check, the duplicate check and the append are a single statement.
    const updated = await this.pool.query<{ words: FoundWord[] }>(
      `UPDATE challenge_plays
          SET words = words || $3::jsonb
        WHERE challenge_id = $1 AND player_id = $2
          AND starts_at <= $5 AND ends_at >= $5
          AND NOT words @> $4::jsonb
        RETURNING words`,
      [
        challengeId,
        playerId,
        JSON.stringify([found]),
        JSON.stringify([{ word: found.word }]),
        now,
      ]
    );
    if (updated.rows[0]) return { ok: true, words: updated.rows[0].words };

    // Work out which condition turned it away.
    const current = await this.pool.query<{ live: boolean }>(
      `SELECT (starts_at <= $3 AND ends_at >= $3) AS live
         FROM challenge_plays WHERE challenge_id = $1 AND player_id = $2`,
      [challengeId, playerId, now]
    );
    return { ok: false, reason: current.rows[0]?.live ? 'already-found' : 'not-playing' };
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}

/** Postgres when configured, memory otherwise. */
export function createChallengeStore(databaseUrl = process.env.DATABASE_URL): ChallengeStore {
  if (databaseUrl) return new PostgresChallengeStore(databaseUrl);
  console.warn(
    'DATABASE_URL is not set: async games are held in memory and will be lost when the server restarts.'
  );
  return new MemoryChallengeStore();
}
