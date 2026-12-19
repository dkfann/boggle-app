import { customAlphabet } from 'nanoid';
import { COUNTDOWN_MS, MEMORIZE_MS, scoreWord } from '../../shared/src/rules.js';
import { rollBoard } from '../../shared/src/dice.js';
import type {
  ChallengeView,
  ChallengeWordResponse,
  ChallengeYou,
  FoundWord,
  GameMode,
  Path,
} from '../../shared/src/protocol.js';
import { checkClaim, scoreRound } from './game.js';
import { solveBoard } from './solver.js';
import type { ChallengeRecord, ChallengeStore, PlayRecord } from './challengeStore.js';

/**
 * Async play: one board, played by each person on their own clock.
 *
 * A challenge is just a board plus the settings it was created with. Each
 * player who opens it gets one "play" - a private window of lead-in plus
 * round length that starts when they press start and cannot be paused or
 * retaken. Once a player's window has closed they see the scoreboard for
 * everyone who has finished so far, ranked by the same duplicate-striking
 * rule as a live round.
 */

/** Shared in a link rather than read aloud, so longer than a room code - and not guessable. */
const challengeId = customAlphabet('ABCDEFGHJKLMNPQRSTUVWXYZ23456789', 8);
const publicPlayId = customAlphabet('abcdefghijklmnopqrstuvwxyz0123456789', 12);

export const MAX_CHALLENGE_PLAYERS = 20;

export type StartResult =
  | { ok: true; view: ChallengeView }
  | { ok: false; error: 'not-found' | 'full' };

function totalScore(words: readonly FoundWord[]): number {
  let total = 0;
  for (const entry of words) total += entry.score;
  return total;
}

export class ChallengeService {
  constructor(
    private store: ChallengeStore,
    /** Injectable so tests can move the clock instead of waiting on it. */
    private now: () => number = Date.now
  ) {}

  async create(durationMs: number, mode: GameMode): Promise<ChallengeRecord> {
    // A collision is vanishingly unlikely; retrying keeps it a non-event.
    for (;;) {
      const record: ChallengeRecord = {
        id: challengeId(),
        board: rollBoard(),
        mode,
        durationMs,
        createdAt: this.now(),
      };
      if (await this.store.createChallenge(record)) return record;
    }
  }

  /** What one player is allowed to see of a challenge right now. */
  async view(id: string, playerId: string | null): Promise<ChallengeView | null> {
    const challenge = await this.store.getChallenge(id.toUpperCase());
    if (!challenge) return null;
    const plays = await this.store.listPlays(challenge.id);
    return this.buildView(challenge, plays, playerId);
  }

  /**
   * Start this player's round. Calling it again - a reload mid-round, a second
   * tab - returns the round already under way rather than a fresh clock.
   */
  async start(id: string, playerId: string, playerName: string): Promise<StartResult> {
    const challenge = await this.store.getChallenge(id.toUpperCase());
    if (!challenge) return { ok: false, error: 'not-found' };

    const now = this.now();
    // Same lead-in as a live round: the countdown, or hidden mode's memorize
    // window. It does not eat into the round length either way.
    const leadIn = challenge.mode === 'hidden' ? MEMORIZE_MS : COUNTDOWN_MS;
    const play = await this.store.createPlay(
      {
        publicId: publicPlayId(),
        challengeId: challenge.id,
        playerId,
        playerName,
        startsAt: now + leadIn,
        endsAt: now + leadIn + challenge.durationMs,
        words: [],
      },
      MAX_CHALLENGE_PLAYERS
    );
    if (!play) return { ok: false, error: 'full' };

    const plays = await this.store.listPlays(challenge.id);
    return { ok: true, view: this.buildView(challenge, plays, playerId) };
  }

  /** The server is the only authority on a word, exactly as in a live round. */
  async submit(
    id: string,
    playerId: string,
    rawWord: string,
    path: Path
  ): Promise<ChallengeWordResponse | null> {
    const challenge = await this.store.getChallenge(id.toUpperCase());
    if (!challenge) return null;

    const word = String(rawWord ?? '').toUpperCase();
    // "Already found" is settled by the store, atomically with the append.
    const refusal = checkClaim(challenge.board, word, path, false);
    if (refusal) return { ok: false, word, reason: refusal };

    const score = scoreWord(word);
    const added = await this.store.addWord(challenge.id, playerId, { word, score, path }, this.now());
    if (!added.ok) return { ok: false, word, reason: added.reason };

    return { ok: true, word, score, path, total: totalScore(added.words) };
  }

  private buildView(
    challenge: ChallengeRecord,
    plays: PlayRecord[],
    playerId: string | null
  ): ChallengeView {
    const now = this.now();
    const finished = (play: PlayRecord) => now > play.endsAt;
    const mine = playerId ? plays.find((play) => play.playerId === playerId) : undefined;

    let you: ChallengeYou;
    if (!mine) {
      you = { status: 'new' };
    } else if (!finished(mine)) {
      you = {
        status: 'playing',
        id: mine.publicId,
        board: challenge.board,
        startsAt: mine.startsAt,
        endsAt: mine.endsAt,
        words: mine.words,
        score: totalScore(mine.words),
      };
    } else {
      // Only finished rounds are scored: someone still playing has a list
      // that is still growing, and striking against it would shift under them.
      const results = scoreRound(
        plays.filter(finished).map((play) => ({
          id: play.publicId,
          name: play.playerName,
          words: new Map(play.words.map((entry) => [entry.word, entry])),
        }))
      );
      you = {
        status: 'finished',
        id: mine.publicId,
        board: challenge.board,
        results,
        // ~2ms, so it is solved on demand rather than stored.
        boardWords: solveBoard(challenge.board),
      };
    }

    return {
      id: challenge.id,
      durationMs: challenge.durationMs,
      mode: challenge.mode,
      createdAt: challenge.createdAt,
      players: plays.map((play) => ({
        id: play.publicId,
        name: play.playerName,
        finished: finished(play),
      })),
      you,
      serverTime: now,
    };
  }
}
