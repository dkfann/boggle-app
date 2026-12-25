import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import type { ChallengeView, ChallengeYou, FoundWord, Path } from '../../../shared/src/protocol';
import { GAME_MODE_OPTIONS } from '../../../shared/src/rules';
import {
  ApiError,
  fetchChallenge,
  readChallengeName,
  startChallenge,
  submitChallengeWord,
  writeChallengeName,
} from '../game/challengeApi';
import type { Feedback } from '../game/GameProvider';
import { describeDuration } from '../game/formatDuration';
import { useHasPassed } from '../game/useClock';
import Countdown from '../components/Countdown';
import FoundWords from '../components/FoundWords';
import PlayBoard from '../components/PlayBoard';
import Results from '../components/Results';
import Timer from '../components/Timer';

type Playing = Extract<ChallengeYou, { status: 'playing' }>;

/** How often the scoreboard re-checks for newly finished players while it is on screen. */
const RESULTS_POLL_MS = 20_000;

let feedbackId = 0;

function describePlayers(count: number): string {
  return `${count} player${count === 1 ? '' : 's'}`;
}

/** The link to this challenge plus a copy button - the whole point of a challenge is sending it on. */
function ShareLink({ label }: { label: string }) {
  const [copied, setCopied] = useState(false);
  const url = window.location.href;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="share">
      <span className="share__label">{label}</span>
      <div className="share__row">
        <input
          className="field__input share__url"
          value={url}
          readOnly
          aria-label="Link to this challenge"
          onFocus={(event) => event.target.select()}
        />
        <button type="button" className="button button--ghost" onClick={copy}>
          {copied ? 'Copied' : 'Copy link'}
        </button>
      </div>
    </div>
  );
}

interface IntroProps {
  view: ChallengeView;
  error: string | null;
  onStart: (name: string) => Promise<void>;
  onHome: () => void;
}

/** Before your round: what you are about to play, who already has, and the start button. */
function Intro({ view, error, onStart, onHome }: IntroProps) {
  const [name, setName] = useState(readChallengeName);
  const [starting, setStarting] = useState(false);
  const modeOption = GAME_MODE_OPTIONS.find((option) => option.mode === view.mode);

  const start = async (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim() || starting) return;
    setStarting(true);
    await onStart(name.trim());
    // Only reached with the button still on screen if the start was refused.
    setStarting(false);
  };

  return (
    <div className="lobby">
      <section className="panel lobby__wide">
        <header className="panel__header">
          <h2>Challenge</h2>
          <span className="panel__note">{view.id}</span>
        </header>
        <ShareLink label="Anyone with this link plays the same board, whenever they like." />
      </section>

      {error && (
        <div className="alert lobby__wide" role="alert">
          <span>{error}</span>
        </div>
      )}

      <form className="panel panel--form" onSubmit={start}>
        <header className="panel__header">
          <h2>Your round</h2>
        </header>
        <label className="field">
          <span className="field__label">Your name</span>
          <input
            className="field__input"
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={16}
            placeholder="Alex"
            autoFocus
            autoComplete="nickname"
          />
        </label>
        <button type="submit" className="button button--block" disabled={!name.trim() || starting}>
          {starting ? 'Starting...' : 'Start my round'}
        </button>
        <p className="empty">
          The clock starts as soon as you press start. It cannot be paused, and you get one go.
        </p>
      </form>

      <section className="panel">
        <header className="panel__header">
          <h2>Played so far</h2>
          <span className="panel__note">{view.players.length}</span>
        </header>
        {view.players.length === 0 ? (
          <p className="empty">Nobody yet. Scores are revealed once you have played.</p>
        ) : (
          <>
            <ul className="scores">
              {view.players.map((player) => (
                <li key={player.id} className="scores__row">
                  <span className="scores__name">{player.name}</span>
                  <span className={`ready${player.finished ? ' ready--on' : ''}`}>
                    {player.finished ? 'finished' : 'playing now'}
                  </span>
                </li>
              ))}
            </ul>
            <p className="empty">Scores are revealed once you have played.</p>
          </>
        )}
      </section>

      <section className="panel">
        <header className="panel__header">
          <h2>How it works</h2>
        </header>
        <ul className="rules">
          <li>{describeDuration(view.durationMs)} on the clock.</li>
          {view.mode === 'hidden' && <li>{modeOption?.description}</li>}
          <li>Trace words through dice that touch - sideways, down or diagonally.</li>
          <li>No die twice in one word. Three letters minimum. Qu counts as two.</li>
          <li>3-4 letters score 1, 5 score 2, 6 score 3, 7 score 5, 8+ score 11.</li>
          <li>Any word two players both find is struck from both lists.</li>
        </ul>
      </section>

      <div className="lobby__actions">
        <button type="button" className="button button--ghost" onClick={onHome}>
          Back to the start
        </button>
      </div>
    </div>
  );
}

interface RoundProps {
  challengeId: string;
  mode: ChallengeView['mode'];
  you: Playing;
  clockOffset: number;
  /** Called once the clock has run out, and again until the page moves on to the results. */
  onTimeUp: () => void;
}

/** The round itself. Same board, clock and lead-in as a live room - only the transport differs. */
function Round({ challengeId, mode, you, clockOffset, onTimeUp }: RoundProps) {
  // Newest first: the list reads as a feed while playing.
  const [words, setWords] = useState<FoundWord[]>(() => [...you.words].reverse());
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [sendFailed, setSendFailed] = useState(false);

  const started = useHasPassed(you.startsAt, clockOffset);
  const ended = useHasPassed(you.endsAt, clockOffset);

  // The server decides when the round is over. Ask shortly after our own clock
  // says so, and keep asking in case the two clocks disagree by a moment.
  useEffect(() => {
    if (!ended) return;
    const first = window.setTimeout(onTimeUp, 400);
    const retry = window.setInterval(onTimeUp, 2000);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(retry);
    };
  }, [ended, onTimeUp]);

  const submit = useCallback(
    (word: string, path: Path) => {
      submitChallengeWord(challengeId, word, path).then(
        (result) => {
          setSendFailed(false);
          if (result.ok) {
            const found = { word: result.word, score: result.score, path: result.path };
            setWords((current) =>
              current.some((entry) => entry.word === found.word) ? current : [found, ...current]
            );
          }
          setFeedback({
            id: ++feedbackId,
            word: result.word,
            accepted: result.ok,
            score: result.ok ? result.score : 0,
            reason: result.ok ? undefined : result.reason,
          });
        },
        () => {
          // The word never reached the server, so it has not been judged
          // either way - say so rather than showing it as rejected.
          setSendFailed(true);
        }
      );
    },
    [challengeId]
  );

  const score = useMemo(() => words.reduce((sum, entry) => sum + entry.score, 0), [words]);

  const playing = started && !ended;
  // Identical to a live room: default mode conceals the board through the
  // lead-in; hidden mode shows it then and conceals it once play begins.
  const hiddenMode = mode === 'hidden';
  const concealed = hiddenMode ? started : !started;
  const leadIn = !started;

  return (
    <>
      <header className="hud">
        <Timer endsAt={you.endsAt} clockOffset={clockOffset} />
        <div className="hud__meta">
          <span className="hud__code">{challengeId}</span>
          {sendFailed && <span className="hud__warn">last word not sent - try again</span>}
        </div>
        <div className="hud__score">
          <span className="hud__score-value">{score}</span>
          <span className="hud__score-label">points</span>
        </div>
      </header>

      <div className="stage">
        <div className="stage__board">
          <PlayBoard
            board={you.board}
            enabled={playing}
            concealed={concealed}
            feedback={feedback}
            maskTrace={hiddenMode}
            onSubmit={submit}
          />
          {leadIn && !hiddenMode && (
            <Countdown startsAt={you.startsAt} clockOffset={clockOffset} label="Get ready" />
          )}
          {leadIn && hiddenMode && (
            <Countdown
              startsAt={you.startsAt}
              clockOffset={clockOffset}
              label="Memorize the board"
              variant="bar"
            />
          )}
        </div>

        <aside className="stage__side">
          <FoundWords words={words} />
        </aside>
      </div>
    </>
  );
}

export default function ChallengePage() {
  const { challengeId } = useParams<{ challengeId: string }>();
  const id = challengeId?.toUpperCase() ?? '';
  const navigate = useNavigate();

  const [view, setView] = useState<ChallengeView | null>(null);
  const [clockOffset, setClockOffset] = useState(0);
  /** Could not load the challenge at all. */
  const [loadError, setLoadError] = useState<string | null>(null);
  /** Loaded fine, but the start was refused (the challenge is full, say). */
  const [startError, setStartError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  /** Ignore a response that lands after a newer request has been made. */
  const latest = useRef(0);

  /** Whether a challenge is on screen, readable from callbacks without re-creating them. */
  const loaded = useRef(false);

  const apply = useCallback((next: ChallengeView) => {
    loaded.current = true;
    setView(next);
    setClockOffset(next.serverTime - Date.now());
    setLoadError(null);
  }, []);

  const refresh = useCallback(async () => {
    const request = ++latest.current;
    try {
      const next = await fetchChallenge(id);
      if (request === latest.current) apply(next);
    } catch (failure) {
      if (request !== latest.current) return;
      const message = failure instanceof Error ? failure.message : 'Something went wrong.';
      if (failure instanceof ApiError && failure.status === 404) {
        loaded.current = false;
        setView(null);
        setLoadError(message);
      } else if (!loaded.current) {
        setLoadError(message);
      }
      // Otherwise it is a blip while the challenge is already on screen - not worth
      // replacing it with an error page; the next refresh will catch up.
    }
  }, [id, apply]);

  useEffect(() => {
    if (!id) {
      navigate('/', { replace: true });
      return;
    }
    loaded.current = false;
    setView(null);
    setLoadError(null);
    void refresh();
  }, [id, navigate, refresh]);

  const start = useCallback(
    async (name: string) => {
      writeChallengeName(name);
      setStartError(null);
      const request = ++latest.current;
      try {
        const next = await startChallenge(id, name);
        if (request === latest.current) apply(next);
      } catch (failure) {
        setStartError(failure instanceof Error ? failure.message : 'Something went wrong.');
      }
    },
    [id, apply]
  );

  const status = view?.you.status;

  // While the scoreboard is up, pick up other players as they finish: on a
  // slow timer, and straight away whenever the tab comes back into view.
  useEffect(() => {
    if (status !== 'finished') return;
    const tick = () => {
      if (document.visibilityState === 'visible') void refresh();
    };
    const interval = window.setInterval(tick, RESULTS_POLL_MS);
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [status, refresh]);

  const refreshNow = async () => {
    setRefreshing(true);
    await refresh();
    setRefreshing(false);
  };

  if (!view) {
    return (
      <main className="splash">
        {loadError ? (
          <>
            <h1>{loadError}</h1>
            <button type="button" className="button" onClick={() => navigate('/')}>
              Back to the start
            </button>
          </>
        ) : (
          <h1>Loading challenge...</h1>
        )}
      </main>
    );
  }

  const { you } = view;

  if (you.status === 'new') {
    return (
      <main className="room">
        <Intro view={view} error={startError} onStart={start} onHome={() => navigate('/')} />
      </main>
    );
  }

  if (you.status === 'playing') {
    return (
      <main className="room room--playing">
        <Round
          // A fresh round (there is only ever one per player) starts from the
          // server's word list; later refreshes must not reset what is on screen.
          key={you.id}
          challengeId={view.id}
          mode={view.mode}
          you={you}
          clockOffset={clockOffset}
          onTimeUp={refresh}
        />
      </main>
    );
  }

  const stillPlaying = view.players.filter((player) => !player.finished).length;
  const alone = you.results.length === 1;
  const mine = you.results.find((result) => result.playerId === you.id);

  return (
    <main className="room">
      <Results
        results={you.results}
        boardWords={you.boardWords}
        board={you.board}
        playerId={you.id}
        durationMs={view.durationMs}
        mode={view.mode}
        headline={alone ? `You scored ${mine?.totalScore ?? 0}` : undefined}
        notice={
          <section className="panel">
            <ShareLink
              label={
                alone
                  ? 'Send this link to see how someone else does on the same board.'
                  : `${describePlayers(you.results.length)} finished so far. Anyone with this link can still play.`
              }
            />
            {stillPlaying > 0 && (
              <p className="empty">
                {describePlayers(stillPlaying)} playing right now - their score will appear when
                their clock runs out.
              </p>
            )}
          </section>
        }
      >
        <div className="results__actions">
          <button type="button" className="button" onClick={refreshNow} disabled={refreshing}>
            {refreshing ? 'Checking...' : 'Check for new scores'}
          </button>
          <button type="button" className="button button--ghost" onClick={() => navigate('/challenge/new')}>
            New challenge
          </button>
          <button type="button" className="button button--ghost" onClick={() => navigate('/')}>
            Back to the start
          </button>
        </div>
      </Results>
    </main>
  );
}
