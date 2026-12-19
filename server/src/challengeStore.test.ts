import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MemoryChallengeStore,
  PostgresChallengeStore,
  type ChallengeRecord,
  type ChallengeStore,
  type PlayRecord,
} from './challengeStore.js';

/**
 * One contract, run against every store, so the in-memory store used in
 * development cannot quietly drift from the Postgres one used in production.
 *
 * The Postgres half needs a real database and is skipped without one:
 *
 *   TEST_DATABASE_URL=postgres://user:pass@localhost:5432/scratch npm test
 *
 * Point it at a scratch database - it creates the tables and writes rows.
 */

const BOARD = ['Qu', 'I', 'T', 'S', 'A', 'E', 'R', 'N', 'D', 'L', 'O', 'P', 'C', 'H', 'M', 'B'];
const QUIT = { word: 'QUIT', score: 1, path: [0, 1, 2] };
const TIE = { word: 'TIE', score: 1, path: [2, 1, 5] };

let counter = 0;
/** Unique per test, so runs against a shared database never collide. */
function unique(prefix: string): string {
  return `${prefix}${Date.now().toString(36)}${(counter++).toString(36)}`.toUpperCase();
}

function challenge(): ChallengeRecord {
  return { id: unique('T'), board: BOARD, mode: 'hidden', durationMs: 120_000, createdAt: 1_000 };
}

function play(challengeId: string, playerId: string, overrides: Partial<PlayRecord> = {}): PlayRecord {
  return {
    publicId: unique('p').toLowerCase(),
    challengeId,
    playerId,
    playerName: 'Ann',
    startsAt: 5_000,
    endsAt: 125_000,
    words: [],
    ...overrides,
  };
}

function contract(name: string, makeStore: () => ChallengeStore | null): void {
  const store = makeStore();
  const run = (title: string, body: (store: ChallengeStore) => Promise<void>) => {
    test(`${name}: ${title}`, { skip: store ? false : 'TEST_DATABASE_URL is not set' }, async () => {
      await store!.init();
      await body(store!);
    });
  };

  run('init is safe to repeat', async (s) => {
    await s.init();
    await s.init();
  });

  run('a challenge round-trips, and its id cannot be reused', async (s) => {
    const record = challenge();
    assert.equal(await s.createChallenge(record), true);
    assert.deepEqual(await s.getChallenge(record.id), record);
    assert.equal(await s.createChallenge({ ...record, mode: 'default' }), false);
    assert.equal((await s.getChallenge(record.id))?.mode, 'hidden', 'the original is untouched');
    assert.equal(await s.getChallenge('NOSUCHID'), null);
  });

  run('a player gets one play per challenge', async (s) => {
    const record = challenge();
    await s.createChallenge(record);

    const first = play(record.id, 'player-one');
    assert.deepEqual(await s.createPlay(first, 5), first);

    // A second attempt hands back the first, clock and all.
    const again = await s.createPlay(play(record.id, 'player-one', { startsAt: 999_000, endsAt: 999_999 }), 5);
    assert.deepEqual(again, first);
    assert.deepEqual(await s.listPlays(record.id), [first]);
  });

  run('plays are listed in the order they started, per challenge', async (s) => {
    const a = challenge();
    const b = challenge();
    await s.createChallenge(a);
    await s.createChallenge(b);
    await s.createPlay(play(a.id, 'player-one', { playerName: 'Ann' }), 5);
    await s.createPlay(play(a.id, 'player-two', { playerName: 'Bob' }), 5);
    await s.createPlay(play(b.id, 'player-one', { playerName: 'Cy' }), 5);

    assert.deepEqual(
      (await s.listPlays(a.id)).map((entry) => entry.playerName),
      ['Ann', 'Bob']
    );
    assert.deepEqual(
      (await s.listPlays(b.id)).map((entry) => entry.playerName),
      ['Cy']
    );
    assert.deepEqual(await s.listPlays('NOSUCHID'), []);
  });

  run('a full challenge turns new players away but lets existing ones back in', async (s) => {
    const record = challenge();
    await s.createChallenge(record);
    const first = play(record.id, 'player-one');
    await s.createPlay(first, 2);
    await s.createPlay(play(record.id, 'player-two'), 2);

    assert.equal(await s.createPlay(play(record.id, 'player-three'), 2), null);
    assert.deepEqual(await s.createPlay(play(record.id, 'player-one'), 2), first);
    assert.equal((await s.listPlays(record.id)).length, 2);
  });

  run('words append in order, once each, only while the clock runs', async (s) => {
    const record = challenge();
    await s.createChallenge(record);
    await s.createPlay(play(record.id, 'player-one'), 5);

    assert.deepEqual(await s.addWord(record.id, 'player-one', QUIT, 4_999), {
      ok: false,
      reason: 'not-playing',
    });
    assert.deepEqual(await s.addWord(record.id, 'player-one', QUIT, 5_000), { ok: true, words: [QUIT] });
    assert.deepEqual(await s.addWord(record.id, 'player-one', QUIT, 6_000), {
      ok: false,
      reason: 'already-found',
    });
    assert.deepEqual(await s.addWord(record.id, 'player-one', TIE, 125_000), {
      ok: true,
      words: [QUIT, TIE],
    });
    assert.deepEqual(
      await s.addWord(record.id, 'player-one', { word: 'ROLE', score: 1, path: [6, 10, 9, 5] }, 125_001),
      { ok: false, reason: 'not-playing' }
    );
    assert.deepEqual(await s.addWord(record.id, 'nobody', QUIT, 6_000), {
      ok: false,
      reason: 'not-playing',
    });

    assert.deepEqual((await s.listPlays(record.id))[0].words, [QUIT, TIE]);
  });

  run('the same word submitted twice at once lands exactly once', async (s) => {
    const record = challenge();
    await s.createChallenge(record);
    await s.createPlay(play(record.id, 'player-one'), 5);

    const results = await Promise.all(
      Array.from({ length: 8 }, () => s.addWord(record.id, 'player-one', QUIT, 6_000))
    );
    assert.equal(results.filter((result) => result.ok).length, 1);
    assert.deepEqual((await s.listPlays(record.id))[0].words, [QUIT]);
  });

  test(`${name}: close`, { skip: !store }, async () => {
    await store!.close();
  });
}

contract('memory store', () => new MemoryChallengeStore());
contract('postgres store', () =>
  process.env.TEST_DATABASE_URL ? new PostgresChallengeStore(process.env.TEST_DATABASE_URL) : null
);
