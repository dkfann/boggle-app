import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { GameMode } from '../../../shared/src/protocol';
import {
  DEFAULT_GAME_DURATION_MS,
  DEFAULT_GAME_MODE,
  DURATION_OPTIONS,
  GAME_MODE_OPTIONS,
} from '../../../shared/src/rules';
import { createChallenge } from '../game/challengeApi';
import { describeDuration } from '../game/formatDuration';

/**
 * Set up a challenge: pick the settings, get a link. The board is rolled
 * here and fixed for everyone who opens that link; the creator plays their
 * own round from the challenge page like anyone else.
 */
export default function NewChallenge() {
  const navigate = useNavigate();
  const [durationMs, setDurationMs] = useState(DEFAULT_GAME_DURATION_MS);
  const [mode, setMode] = useState<GameMode>(DEFAULT_GAME_MODE);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const create = async () => {
    setCreating(true);
    setError(null);
    try {
      const { id } = await createChallenge(durationMs, mode);
      navigate(`/challenge/${id}`, { replace: true });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Something went wrong. Try again.');
      setCreating(false);
    }
  };

  return (
    <main className="room">
      <div className="lobby">
        <section className="panel lobby__wide">
          <header className="panel__header">
            <h2>New challenge</h2>
          </header>
          <p className="empty">
            Play a round whenever suits you, then send the link. Everyone who opens it plays the
            same board on their own clock, and the scores fill in as people finish.
          </p>
        </section>

        {error && (
          <div className="alert lobby__wide" role="alert">
            <span>{error}</span>
          </div>
        )}

        <section className="panel">
          <header className="panel__header">
            <h2>Round length</h2>
          </header>
          <div className="tabs" role="radiogroup" aria-label="Round length">
            {DURATION_OPTIONS.map((option) => (
              <button
                key={option.ms}
                type="button"
                role="radio"
                aria-checked={durationMs === option.ms}
                className={`tabs__tab${durationMs === option.ms ? ' tabs__tab--on' : ''}`}
                onClick={() => setDurationMs(option.ms)}
              >
                {option.label} ({describeDuration(option.ms)})
              </button>
            ))}
          </div>
        </section>

        <section className="panel">
          <header className="panel__header">
            <h2>Mode</h2>
          </header>
          <div className="tabs" role="radiogroup" aria-label="Mode">
            {GAME_MODE_OPTIONS.map((option) => (
              <button
                key={option.mode}
                type="button"
                role="radio"
                aria-checked={mode === option.mode}
                className={`tabs__tab${mode === option.mode ? ' tabs__tab--on' : ''}`}
                onClick={() => setMode(option.mode)}
              >
                {option.label}
              </button>
            ))}
          </div>
          <p className="empty">{GAME_MODE_OPTIONS.find((option) => option.mode === mode)?.description}</p>
        </section>

        <div className="lobby__actions">
          <button type="button" className="button" onClick={create} disabled={creating}>
            {creating ? 'Creating...' : 'Create challenge'}
          </button>
          <button type="button" className="button button--ghost" onClick={() => navigate('/')}>
            Back
          </button>
        </div>
      </div>
    </main>
  );
}
