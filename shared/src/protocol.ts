import { Board, GameMode, Path } from './rules.js';

export type { Board, GameMode, Path };

export type GamePhase = 'lobby' | 'countdown' | 'playing' | 'ended';

export interface PlayerInfo {
  id: string;
  name: string;
  isHost: boolean;
  isReady: boolean;
  connected: boolean;
  /** Live running score, before end-of-game duplicate cancellation. */
  score: number;
  wordCount: number;
}

/** A word the player successfully claimed during the round. */
export interface FoundWord {
  word: string;
  score: number;
  path: Path;
}

/** One word that exists on the board, with a path proving it. */
export interface BoardWord {
  word: string;
  score: number;
  path: Path;
}

export interface ScoredWord {
  word: string;
  score: number;
  /** True when another player also found this word, which strikes it per official rules. */
  duplicate: boolean;
}

export interface PlayerResult {
  playerId: string;
  playerName: string;
  words: ScoredWord[];
  /** Sum of every word found, before duplicates are struck. */
  rawScore: number;
  /** Official score: duplicates struck from every list. */
  totalScore: number;
}

/**
 * A chat message, only exchangeable once a round has ended - see
 * rooms.ts#addChatMessage. Letting it run during play would let players
 * trade real-time hints and undermine the duplicate-word scoring rule.
 */
export interface ChatMessage {
  id: string;
  playerId: string;
  playerName: string;
  text: string;
  sentAt: number;
}

export interface RoomState {
  id: string;
  hostId: string;
  players: PlayerInfo[];
  phase: GamePhase;
  board: Board | null;
  /** Server clock timestamps; the client corrects for its own clock offset. */
  startsAt: number | null;
  endsAt: number | null;
  yourPlayerId: string;
  yourWords: FoundWord[];
  yourScore: number;
  chatMessages: ChatMessage[];
  /** The room's current round length - the default until a round has been played, then whatever it was last started with. */
  durationMs: number;
  /** The room's current game mode - same lifecycle as durationMs. */
  mode: GameMode;
}

export type WordRejection =
  | 'too-short'
  | 'already-found'
  | 'not-on-board'
  | 'not-a-word'
  | 'not-playing';

export type ClientMessage =
  | { type: 'join'; roomId: string | null; playerId: string; playerName: string }
  | { type: 'set_ready'; ready: boolean }
  | { type: 'start_game'; durationMs: number; mode: GameMode }
  | { type: 'submit_word'; word: string; path: Path }
  | { type: 'send_chat'; text: string }
  | { type: 'leave' }
  | { type: 'pong' };

export type ServerMessage =
  | { type: 'joined'; room: RoomState; serverTime: number }
  | { type: 'room_update'; players: PlayerInfo[]; hostId: string }
  | {
      type: 'game_started';
      board: Board;
      startsAt: number;
      endsAt: number;
      durationMs: number;
      mode: GameMode;
      serverTime: number;
    }
  | { type: 'word_accepted'; word: string; score: number; path: Path; total: number }
  | { type: 'word_rejected'; word: string; reason: WordRejection }
  | { type: 'score_update'; playerId: string; score: number; wordCount: number }
  | {
      type: 'game_ended';
      results: PlayerResult[];
      /** Every word the board contained, sent once; clients derive each player's misses. */
      boardWords: BoardWord[];
      board: Board;
    }
  | { type: 'chat_message'; message: ChatMessage }
  | { type: 'error'; message: string }
  | { type: 'ping' };

export const REJECTION_TEXT: Record<WordRejection, string> = {
  'too-short': 'Too short',
  'already-found': 'Already found',
  'not-on-board': 'Not on the board',
  'not-a-word': 'Invalid word',
  'not-playing': 'Round is not running',
};

/**
 * Async play ("challenges"): one fixed board that people play on their own
 * time. Everything below travels over the HTTP API in server/src/api.ts, not
 * the WebSocket - there are no live peers to keep in sync, and the state has
 * to outlive the server process anyway.
 */

/** Someone who has started a round on a challenge. `id` is public, not their secret player id. */
export interface ChallengePlayer {
  id: string;
  name: string;
  /** False while their clock is still running. */
  finished: boolean;
}

export type ChallengeYou =
  /** Has not started. The board is withheld so nobody can study it first. */
  | { status: 'new' }
  | {
      status: 'playing';
      id: string;
      board: Board;
      /** Server clock timestamps, exactly as in a live round. */
      startsAt: number;
      endsAt: number;
      words: FoundWord[];
      score: number;
    }
  | {
      status: 'finished';
      id: string;
      board: Board;
      /** Everyone who has finished so far, scored against each other. */
      results: PlayerResult[];
      boardWords: BoardWord[];
    };

export interface ChallengeView {
  id: string;
  durationMs: number;
  mode: GameMode;
  createdAt: number;
  players: ChallengePlayer[];
  you: ChallengeYou;
  serverTime: number;
}

export type ChallengeWordResponse =
  | { ok: true; word: string; score: number; path: Path; total: number }
  | { ok: false; word: string; reason: WordRejection };
