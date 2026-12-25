import test from 'node:test';
import assert from 'node:assert/strict';
import { COUNTDOWN_MS, MEMORIZE_MS } from '../../shared/src/rules.js';
import type { ChallengeView, ChallengeWordResponse } from '../../shared/src/protocol.js';
import { loadDictionary } from './dictionary.js';
import { MemoryChallengeStore } from './challengeStore.js';
import { ChallengeService, MAX_CHALLENGE_PLAYERS } from './challenges.js';

loadDictionary();

//   Qu I  T  S
//   A  E  R  N
//   D  L  O  P
//   C  H  M  B
const BOARD = ['Qu', 'I', 'T', 'S', 'A', 'E', 'R', 'N', 'D', 'L', 'O', 'P', 'C', 'H', 'M', 'B'];
const QUIT = [0, 1, 2];
const TIE = [2, 1, 5];
const ROLE = [6, 10, 9, 5];
const DURATION = 120_000;

/** A service on a clock the test controls, with the board pinned to BOARD. */
async function setup(mode: 'default' | 'hidden' = 'default') {
  const clock = { now: 1_000_000 };
  const store = new MemoryChallengeStore();
  const service = new ChallengeService(store, () => clock.now);
  const created = await service.create(DURATION, mode);
  // The board is random; pin it so the test knows what is on it.
  (await store.getChallenge(created.id))!.board.splice(0, 16, ...BOARD);
  return { clock, service, id: created.id };
}

async function start(service: ChallengeService, id: string, playerId: string, name: string) {
  const result = await service.start(id, playerId, name);
  assert.ok(result.ok, 'expected the round to start');
  return result.view;
}

function reason(result: ChallengeWordResponse | null): string {
  if (!result) return 'no such challenge';
  return result.ok ? `accepted (${result.score} pts)` : result.reason;
}

function playing(view: ChallengeView) {
  assert.equal(view.you.status, 'playing');
  return view.you as Extract<ChallengeView['you'], { status: 'playing' }>;
}

function finished(view: ChallengeView | null) {
  assert.ok(view);
  assert.equal(view.you.status, 'finished');
  return view.you as Extract<ChallengeView['you'], { status: 'finished' }>;
}

test('the board is withheld until a player starts their round', async () => {
  const { service, id } = await setup();

  const cold = await service.view(id, 'player-one');
  assert.ok(cold);
  assert.deepEqual(cold.you, { status: 'new' });
  assert.ok(!JSON.stringify(cold).includes('Qu'), 'no trace of the board before starting');

  const view = await start(service, id, 'player-one', 'Ann');
  assert.deepEqual(playing(view).board, BOARD);
});

test('unknown challenges are reported as missing, and ids are case-insensitive', async () => {
  const { service, id } = await setup();
  assert.equal(await service.view('NOPE2345', 'player-one'), null);
  assert.deepEqual(await service.start('NOPE2345', 'player-one', 'Ann'), {
    ok: false,
    error: 'not-found',
  });
  assert.equal(await service.submit('NOPE2345', 'player-one', 'QUIT', QUIT), null);
  assert.ok(await service.view(id.toLowerCase(), null));
});

test('each player gets their own clock, started when they press start', async () => {
  const { clock, service, id } = await setup();

  const ann = playing(await start(service, id, 'player-one', 'Ann'));
  assert.equal(ann.startsAt, clock.now + COUNTDOWN_MS);
  assert.equal(ann.endsAt, clock.now + COUNTDOWN_MS + DURATION);

  clock.now += 60 * 60 * 1000; // an hour later
  const bob = playing(await start(service, id, 'player-two', 'Bob'));
  assert.equal(bob.startsAt, clock.now + COUNTDOWN_MS);
  assert.equal(bob.endsAt, clock.now + COUNTDOWN_MS + DURATION);
});

test('hidden mode uses the memorize window as its lead-in', async () => {
  const { clock, service, id } = await setup('hidden');
  const ann = playing(await start(service, id, 'player-one', 'Ann'));
  assert.equal(ann.startsAt, clock.now + MEMORIZE_MS);
  assert.equal(ann.endsAt, clock.now + MEMORIZE_MS + DURATION);
});

test('starting again resumes the same round instead of resetting the clock', async () => {
  const { clock, service, id } = await setup();
  const first = playing(await start(service, id, 'player-one', 'Ann'));

  clock.now += COUNTDOWN_MS + 10_000;
  assert.equal(reason(await service.submit(id, 'player-one', 'QUIT', QUIT)), 'accepted (1 pts)');

  const again = playing(await start(service, id, 'player-one', 'Ann'));
  assert.equal(again.id, first.id);
  assert.equal(again.endsAt, first.endsAt);
  assert.deepEqual(
    again.words.map((entry) => entry.word),
    ['QUIT'],
    'words found before the reload are kept'
  );
  assert.equal(again.score, 1);
});

test('words only count while that player`s clock is running', async () => {
  const { clock, service, id } = await setup();

  assert.equal(
    reason(await service.submit(id, 'player-one', 'QUIT', QUIT)),
    'not-playing',
    'never started'
  );

  await start(service, id, 'player-one', 'Ann');
  assert.equal(
    reason(await service.submit(id, 'player-one', 'QUIT', QUIT)),
    'not-playing',
    'still in the countdown'
  );

  clock.now += COUNTDOWN_MS;
  assert.equal(reason(await service.submit(id, 'player-one', 'QUIT', QUIT)), 'accepted (1 pts)');

  clock.now += DURATION + 1;
  assert.equal(
    reason(await service.submit(id, 'player-one', 'TIE', TIE)),
    'not-playing',
    'time is up'
  );
});

test('submissions are validated exactly like a live round', async () => {
  const { clock, service, id } = await setup();
  await start(service, id, 'player-one', 'Ann');
  clock.now += COUNTDOWN_MS;

  assert.equal(reason(await service.submit(id, 'player-one', 'QU', [0])), 'too-short');
  assert.equal(reason(await service.submit(id, 'player-one', 'QUIT', [0, 1, 3])), 'not-on-board');
  assert.equal(reason(await service.submit(id, 'player-one', 'QUIT', [0, 2, 1])), 'not-on-board');
  assert.equal(reason(await service.submit(id, 'player-one', 'TSR', [2, 3, 6])), 'not-a-word');

  const accepted = await service.submit(id, 'player-one', 'quit', QUIT);
  assert.deepEqual(accepted, { ok: true, word: 'QUIT', score: 1, path: QUIT, total: 1 });
  assert.equal(reason(await service.submit(id, 'player-one', 'QUIT', QUIT)), 'already-found');

  const second = await service.submit(id, 'player-one', 'ROLE', ROLE);
  assert.ok(second?.ok);
  assert.equal(second.total, 2, 'the running total covers every word so far');
});

test('results appear once your round is over, scored across everyone who has finished', async () => {
  const { clock, service, id } = await setup();

  // Ann plays alone first.
  await start(service, id, 'player-one', 'Ann');
  clock.now += COUNTDOWN_MS;
  await service.submit(id, 'player-one', 'QUIT', QUIT);
  await service.submit(id, 'player-one', 'TIE', TIE);
  clock.now += DURATION + 1;

  const alone = finished(await service.view(id, 'player-one'));
  assert.equal(alone.results.length, 1);
  assert.equal(alone.results[0].playerName, 'Ann');
  assert.equal(alone.results[0].totalScore, 2);
  assert.equal(alone.results[0].playerId, alone.id, 'results are keyed by the public id');
  assert.ok(alone.boardWords.length > 100, 'the answer key comes with the results');
  assert.ok(!JSON.stringify(alone).includes('player-one'), 'the secret player id never leaves');

  // Bob opens the link the next day and overlaps with Ann on one word.
  clock.now += 24 * 60 * 60 * 1000;
  await start(service, id, 'player-two', 'Bob');
  clock.now += COUNTDOWN_MS;
  await service.submit(id, 'player-two', 'QUIT', QUIT);
  await service.submit(id, 'player-two', 'ROLE', ROLE);

  // Mid-round, Bob is listed but not yet scored against.
  const during = await service.view(id, 'player-one');
  assert.deepEqual(
    during!.players.map((player) => [player.name, player.finished]),
    [
      ['Ann', true],
      ['Bob', false],
    ]
  );
  assert.equal(finished(during).results.length, 1);
  assert.equal(finished(during).results[0].totalScore, 2, 'an unfinished round strikes nothing');

  clock.now += DURATION + 1;
  for (const viewer of ['player-one', 'player-two']) {
    const { results } = finished(await service.view(id, viewer));
    assert.equal(results.length, 2);
    const byName = Object.fromEntries(results.map((result) => [result.playerName, result]));
    assert.equal(byName.Ann.rawScore, 2);
    assert.equal(byName.Ann.totalScore, 1, 'QUIT is struck for Ann');
    assert.equal(byName.Bob.totalScore, 1, 'and for Bob');
    assert.ok(byName.Ann.words.find((word) => word.word === 'QUIT')?.duplicate);
    assert.ok(!byName.Ann.words.find((word) => word.word === 'TIE')?.duplicate);
  }
});

test('someone who has not played cannot see the scores or the board', async () => {
  const { clock, service, id } = await setup();
  await start(service, id, 'player-one', 'Ann');
  clock.now += COUNTDOWN_MS;
  await service.submit(id, 'player-one', 'QUIT', QUIT);
  clock.now += DURATION + 1;

  for (const viewer of ['player-two', null]) {
    const view = await service.view(id, viewer);
    assert.ok(view);
    assert.deepEqual(view.you, { status: 'new' });
    assert.deepEqual(
      view.players.map((player) => player.name),
      ['Ann'],
      'who has played is visible'
    );
    assert.ok(!JSON.stringify(view).includes('QUIT'));
  }
});

test('a challenge stops taking new players once it is full', async () => {
  const { service, id } = await setup();
  for (let i = 0; i < MAX_CHALLENGE_PLAYERS; i++) {
    await start(service, id, `player-${i}`, `P${i}`);
  }
  assert.deepEqual(await service.start(id, 'one-too-many', 'Late'), { ok: false, error: 'full' });
  // Someone already in can still come back to their round.
  assert.ok((await service.start(id, 'player-0', 'P0')).ok);
});
