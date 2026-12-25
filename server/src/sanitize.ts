import type { Path } from '../../shared/src/protocol.js';

/**
 * Everything a client sends is untrusted. These narrow raw input to the shapes
 * the game logic expects, for the WebSocket and the HTTP API alike.
 */

const MAX_NAME_LENGTH = 16;
const MAX_CHAT_LENGTH = 300;
const CONTROL_CHARS = /[\u0000-\u001F\u007F]/g;

export function sanitizeName(raw: unknown): string {
  const text = typeof raw === 'string' ? raw : '';
  const cleaned = text.replace(CONTROL_CHARS, '').trim().slice(0, MAX_NAME_LENGTH);
  return cleaned || 'Player';
}

export function sanitizeChatText(raw: unknown): string {
  const text = typeof raw === 'string' ? raw : '';
  return text.replace(CONTROL_CHARS, '').trim().slice(0, MAX_CHAT_LENGTH);
}

export function sanitizeId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const id = raw.trim().slice(0, 64);
  return /^[A-Za-z0-9_-]{4,64}$/.test(id) ? id : null;
}

export function sanitizePath(raw: unknown): Path | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 16) return null;
  const path: Path = [];
  for (const value of raw) {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 15) return null;
    path.push(value);
  }
  return path;
}
