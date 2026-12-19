# Boggle

Real-time multiplayer Boggle. Host a room, share the code, and race the same
board - the host picks 2, 3 (the default), or 5 minutes in the lobby. Scoring
follows the
[official rules](https://officialgamerules.org/game-rules/boggle/), including
the rule that trips people up most: any word two players both find is struck
from both lists.

When the round ends you get the full scoreboard **and** the answer key - every
word the board contained, split into what each player found and what they
missed, with a click-to-trace view showing where each word was hiding.

## Running it

```bash
npm run setup
```

```bash
npm run dev
```

The client runs on http://localhost:5173 and proxies `/ws` to the server on
3001. Open a second **tab** to play against yourself - identity is per-tab, so
two tabs are two players.

For a production build, `npm run build` then `npm start`, which serves the built
client and the WebSocket from a single origin on port 3001. `npm run build` is
self-sufficient - it installs `client/` and `server/` dependencies itself
(devDependencies included, regardless of `NODE_ENV`), so it works as a
platform's Build Command straight from a fresh clone with no separate install
step to configure.

```bash
npm test
```

## The rules, as implemented

| Rule | Where |
| --- | --- |
| 16 classic dice, shaken into a 4x4 tray | `shared/src/dice.ts` |
| Letters must adjoin sideways, down or diagonally | `NEIGHBORS` in `shared/src/rules.ts` |
| No die reused within one word | `isValidPath`, a 16-bit visited mask |
| Three letter minimum | `MIN_WORD_LENGTH` |
| `Qu` is one die but two letters | one face is the string `"Qu"` throughout |
| 3-4 = 1, 5 = 2, 6 = 3, 7 = 5, 8+ = 11 | `scoreWord` |
| Duplicate words struck from every list | `endRound` in `server/src/game.ts` |
| Host-selectable round length: 2, 3 (default) or 5 minutes | `DURATION_OPTIONS` in `shared/src/rules.ts` |
| Host-selectable mode: Default, or Hidden (7s to memorize the board, then the letters vanish - the round clock only starts after) | `GAME_MODE_OPTIONS` in `shared/src/rules.ts` |

Every rule lives in `shared/`, imported by both sides, so the client's instant
feedback and the server's authoritative ruling can never disagree.

### The dictionary

[ENABLE1](https://en.wikipedia.org/wiki/Moby_Project), 172,727 words of three
letters or more. It is the right list for these rules because it already
excludes what the rules exclude - proper nouns, abbreviations, contractions and
hyphenated forms - while keeping the plurals and verb forms the rules allow.

## How it is put together

```
shared/    protocol types + pure rules, the single source of truth
server/    ws + express; rooms, round clock, validation, board solver,
           and the HTTP API + Postgres store behind challenges
client/    React 18 + Vite; one socket, one reducer
```

### Server

The dictionary is a prefix trie in flat `Int32Array`s (~388k nodes) rather than
a `Set` or a node-per-object tree. It answers both jobs the game has: an O(len)
check when a word is submitted, and the exhaustive board solve, which walks
prefixes millions of times and wants its children contiguous in memory.

Solving is depth-first from all 16 dice, descending the trie in lockstep with
the path so a dead prefix prunes the whole subtree. Visited dice are a bitmask,
the path and letter stacks are reused, and each word is claimed once by
generation-stamping its terminal node. A full solve is about 2ms, so it runs at
the *start* of the round, during the countdown - the answer key is already in
hand when the clock stops.

The server is the only authority on a word: it re-checks the clock, the path,
the adjacency, the reuse rule and the dictionary for every submission.
Connections are rate limited, payload capped, and heartbeated so dead sockets
do not linger in a room.

### Client

One WebSocket for the whole app, held by `GameProvider` above the router, so
moving between the lobby and a round never tears down the connection. It
reconnects with backoff, wakes immediately when the tab regains focus, and
re-joins with the same identity - a mid-round reload keeps your seat and every
word you had found.

State and actions are separate contexts, and actions are referentially stable,
so a component that only *does* things never re-renders when state changes.

Rendering is kept deliberately narrow:

- **Selection lives in the board subtree.** Tracing a word re-renders the dice
  and nothing else - not the scoreboard, not the timer, not the word list.
- **The clock is its own leaf.** It ticks four times a second but only changes
  state when the displayed second changes, so it re-renders once a second and
  drags nothing with it.
- **The countdown gate is one timeout, not a tick**, so revealing the board
  costs a single re-render.
- **Pointer handling reads geometry once per gesture** and ignores moves that
  stay inside the current die, so a drag does no layout work.
- Panels are `memo`ed with stable props; derived lists (missed words, traces)
  are memoized.

Opponents' scores update live, but never their words - that would hand over the
board.

Hit-testing gives each die a shrunk inner "core" ([`gridMath.ts`](client/src/game/gridMath.ts))
rather than a plain rectangular lookup. A diagonal drag's straight-line path
passes almost exactly through the corner shared by four dice, so ordinary hand
tremor is enough to clip an orthogonal neighbour's rectangle on the way
through; a cell only counts as selected once the pointer is confidently past
its border, not just across it. `npm test` includes a deterministic replay of
that geometry against every diagonal pair on the board under a simulated
tremor.

### Playing

Drag across the dice, or tap them one at a time and tap the last die again to
submit. `Enter` submits, `Escape` clears. Every die is a real focusable button,
so the board is playable from the keyboard.

## Challenges

**Start a challenge** on the home page rolls one board and gives you a link.
Everyone who opens the link plays that same board on their own clock - now, or
next week - and once your round is over you see the scores of everyone who has
finished so far. The scoreboard keeps filling in as more people play.

- A player gets one go per challenge. The clock starts when they press start and
  cannot be paused; reloading mid-round resumes the same round, words and all.
- The board and the scores are withheld until you have played, so opening the
  link gives nothing away.
- Scoring is the live game's: a word two players both found is struck from
  both lists. Only finished rounds are scored against each other, so a score
  can drop when a later player finds the same word.
- Identity is a random id in `localStorage` (not per-tab like a live room), so
  coming back later in the same browser shows you your results. A different
  browser or device is a different player.

It runs over a small HTTP API (`server/src/api.ts`) rather than the WebSocket,
with the rules in `server/src/challenges.ts` and storage behind the
`ChallengeStore` interface in `server/src/challengeStore.ts`.

### Storage

A challenge has to outlive the server process, so it is the one part of the
app that needs a database. Set `DATABASE_URL` to a Postgres connection string:

```bash
DATABASE_URL=postgres://user:password@host:5432/dbname npm start
```

The two tables are created on boot if they are missing, so an empty database
is all the setup there is. **Without `DATABASE_URL`** challenges are kept in memory:
fine for `npm run dev`, but they vanish when the server restarts. If the
database is unreachable, live rooms keep working and challenges answer 503
until it is back.

**On Render:**

1. Dashboard → **New → Postgres**, in the same region as the web service.
2. Copy its **Internal Database URL**.
3. Web service → **Environment** → add `DATABASE_URL` with that value, save,
   and let it redeploy.

A **free** Render Postgres expires 30 days after it is created and is deleted
14 days after that unless upgraded. When that happens, create a new one and
update `DATABASE_URL` - the tables are recreated automatically, but the old
challenges are gone. A free web service also has no persistent disk, which is why
this is Postgres and not a file.

### Testing the Postgres store

`npm test` runs the storage contract against the in-memory store always, and
against Postgres only when told where a scratch database is:

```bash
TEST_DATABASE_URL=postgres://user:password@localhost:5432/scratch npm test
```

## Feature flags

The results screen's **Definition** panel - hover or select a word to see its
meaning, fetched from the free [dictionaryapi.dev](https://dictionaryapi.dev)
- sits behind `VITE_ENABLE_DEFINITIONS`. It's a build-time flag: Vite only
exposes `VITE_`-prefixed env vars to client code, and it bakes the value into
the bundle when `npm run build` runs. There's nothing to read it back out at
runtime, so **flipping it always means a rebuild, not a restart.**

The flag defaults on. Set it to the literal string `false` to disable the
panel entirely - when it's off, the panel doesn't render and the app never
calls the dictionary API, not just a hidden button (verified by grepping the
built bundle: with the flag off, there is no trace of the feature in the
shipped JS at all, and the bundle is a couple KB smaller).

**On Render:**

1. Dashboard → your service → **Environment**.
2. Add `VITE_ENABLE_DEFINITIONS` = `false` (omit it, or set it to anything
   else, to leave the feature on).
3. Save, then trigger a deploy (**Manual Deploy → Deploy latest commit**) -
   Render's autodeploy on save may already do this for you, but env var
   changes don't retroactively affect a build that already ran.

**Locally:** copy [`client/.env.example`](client/.env.example) to
`client/.env.local` (gitignored) with the line uncommented, then restart
`npm run dev` - Vite only reads `.env` files at startup, so a running dev
server won't pick up a change until it restarts.
