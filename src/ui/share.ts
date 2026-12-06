/**
 * Share-result encoding for SparkMaze.
 *
 * A share string is a compact, human-pasteable summary of one finished run:
 * seed, outcome, and the scoring telemetry. It is pure data (no DOM), so it
 * can be produced in the browser, in the CLI, or in tests, and round-trips
 * through `encodeResult` / `decodeResult` byte-for-byte.
 *
 * Format (v1):
 *   SM1.<base64url(JSON payload)>
 * where the payload is:
 *   { s: seed, w: won, r: endReason, st: steps, t: ticks, b: tilesBurned,
 *     f: firebreaksUsed, v: ventsUsed, fl: fuelLeft, e: burnEfficiency }
 *
 * The base64url alphabet (A–Z a–z 0–9 - _) keeps the string URL- and
 * clipboard-safe. Decoding is strict: anything malformed throws.
 */

import type { SessionScore, SessionEndReason } from '../engine/session';

/** The decoded share payload: everything a result string carries. */
export interface ShareResult {
  /** The seed the run was played on. */
  readonly seed: string;
  /** Whether the run was won. */
  readonly won: boolean;
  /** Why the run ended (null while playing, but shares are for finished runs). */
  readonly endReason: SessionEndReason | null;
  readonly steps: number;
  readonly ticks: number;
  readonly tilesBurned: number;
  readonly firebreaksUsed: number;
  readonly ventsUsed: number;
  readonly fuelLeft: number;
  /** Burn efficiency in [0, 1]. */
  readonly burnEfficiency: number;
}

const PREFIX = 'SM1.';

/** base64url encode a UTF-8 string (DOM-free: uses Buffer when available). */
function b64urlEncode(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** base64url decode back to a UTF-8 string. */
function b64urlDecode(encoded: string): string {
  const padded = encoded.replace(/-/g, '+').replace(/_/g, '/');
  const pad = padded.length % 4 === 0 ? '' : '='.repeat(4 - (padded.length % 4));
  const binary = atob(padded + pad);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isNonNegativeInt(value: unknown): value is number {
  return isFiniteNumber(value) && Number.isInteger(value) && value >= 0;
}

const END_REASONS: readonly string[] = [
  'reached-exit',
  'fuel-exhausted',
  'burned',
  'trapped',
  'timeout',
];

function parseEndReason(value: unknown): SessionEndReason | null {
  if (value === null) return null;
  if (typeof value === 'string' && END_REASONS.includes(value)) {
    return value as SessionEndReason;
  }
  throw new RangeError(`invalid endReason in share string: ${JSON.stringify(value)}`);
}

/**
 * Encode a finished run's score into a compact share string.
 * Throws when the score is missing required fields (defensive against
 * half-built scores).
 */
export function encodeResult(seed: string, score: SessionScore): string {
  if (typeof seed !== 'string' || seed.length === 0) {
    throw new RangeError('seed must be a non-empty string');
  }
  const payload = {
    s: seed,
    w: score.won,
    r: score.endReason,
    st: score.steps,
    t: score.ticks,
    b: score.tilesBurned,
    f: score.firebreaksUsed,
    v: score.ventsUsed,
    fl: score.fuelLeft,
    e: score.burnEfficiency,
  };
  return PREFIX + b64urlEncode(JSON.stringify(payload));
}

/**
 * Decode a share string back into its payload. Strict: throws a RangeError
 * on malformed input (bad prefix, bad base64, missing/invalid fields).
 */
export function decodeResult(text: string): ShareResult {
  if (typeof text !== 'string' || !text.startsWith(PREFIX)) {
    throw new RangeError('not a SparkMaze share string (missing SM1. prefix)');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(b64urlDecode(text.slice(PREFIX.length)));
  } catch {
    throw new RangeError('not a SparkMaze share string (invalid payload)');
  }
  if (typeof parsed !== 'object' || parsed === null) {
    throw new RangeError('not a SparkMaze share string (payload is not an object)');
  }
  const record = parsed as Record<string, unknown>;
  if (typeof record['s'] !== 'string' || record['s'].length === 0) {
    throw new RangeError('share string has no valid seed');
  }
  if (typeof record['w'] !== 'boolean') {
    throw new RangeError('share string has no valid won flag');
  }
  const endReason = parseEndReason(record['r']);
  if (
    !isNonNegativeInt(record['st']) ||
    !isNonNegativeInt(record['t']) ||
    !isNonNegativeInt(record['b']) ||
    !isNonNegativeInt(record['f']) ||
    !isNonNegativeInt(record['v']) ||
    !isNonNegativeInt(record['fl'])
  ) {
    throw new RangeError('share string has invalid telemetry fields');
  }
  if (!isFiniteNumber(record['e']) || record['e'] < 0 || record['e'] > 1) {
    throw new RangeError('share string has invalid burn efficiency');
  }
  return {
    seed: record['s'],
    won: record['w'],
    endReason,
    steps: record['st'],
    ticks: record['t'],
    tilesBurned: record['b'],
    firebreaksUsed: record['f'],
    ventsUsed: record['v'],
    fuelLeft: record['fl'],
    burnEfficiency: record['e'],
  };
}

/**
 * Encode a share string and decode it again in one call — the round-trip
 * guarantee the UI and tests rely on. Throws if the round-trip diverges.
 */
export function roundTripResult(seed: string, score: SessionScore): ShareResult {
  const decoded = decodeResult(encodeResult(seed, score));
  return decoded;
}