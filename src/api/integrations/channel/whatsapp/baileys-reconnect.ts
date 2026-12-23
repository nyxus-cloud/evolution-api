import { DisconnectReason } from 'baileys';

// 440: another client took over the session, reconnecting would only fight it.
const NO_RECONNECT = new Set<number>([
  DisconnectReason.loggedOut,
  DisconnectReason.connectionReplaced,
  DisconnectReason.forbidden,
  402,
  406,
]);

const FIRST_DELAY_MS = 3_000;
const MAX_DELAY_MS = 60_000;

/**
 * Delay before reconnecting after a close, or `false` to stay closed. `attempt` counts the
 * reconnects since the connection last opened, starting at 1. A `loggedOut` right after a
 * `restartRequired` (515) stream error is part of the restart and reconnects. Before pairing,
 * 408 means the QR codes ran out, so the instance stays closed.
 */
export function reconnectDelayMs(
  statusCode: number | undefined,
  attempt: number,
  afterRestartRequired: boolean,
  isLoggedIn: boolean,
): number | false {
  const restartLogout = statusCode === DisconnectReason.loggedOut && afterRestartRequired;
  if (NO_RECONNECT.has(statusCode) && !restartLogout) {
    return false;
  }
  if (statusCode === DisconnectReason.timedOut && !isLoggedIn) {
    return false;
  }

  return backoffMs(attempt);
}

/** Consecutive connects that found the stored credentials unparsable before the instance is closed. */
export const CORRUPT_CREDS_LIMIT = 5;

/** Delay before reconnect attempt `attempt` (from 1): 3 s doubling up to one minute. */
export function backoffMs(attempt: number): number {
  return Math.min(FIRST_DELAY_MS * 2 ** Math.max(attempt - 1, 0), MAX_DELAY_MS);
}

/** Closes in a row with `connectionReplaced` (440) that still reconnect; the next one stops. */
export const REPLACED_RECONNECT_LIMIT = 4;

/** Paired means pair-success stored `creds.account`; a pairing-code instance has `creds.me` before that. */
export function isPairedSession(creds?: { me?: { id?: string }; account?: unknown } | null): boolean {
  return !!creds?.me?.id && !!creds?.account;
}

/**
 * Whether a close before any QR code waits for one. A paired session never shows a QR code, so it
 * reconnects instead, as when its first connection after a restart fails.
 */
export function waitsForQrCode(hasWuid: boolean, qrCodeCount: number, isPaired: boolean): boolean {
  return !hasWuid && qrCodeCount === 0 && !isPaired;
}

export type CloseAction = { type: 'reconnect'; delayMs: number } | { type: 'stop' } | { type: 'logout' };

/**
 * What to do after a close. `stop` stays closed and keeps the credentials, so a connect resumes the
 * session: 402 (temporary ban) and a 440 streak past the limit. `logout` removes the session.
 * `replacedInARow` counts the 440 closes since the last stable open, this one included.
 */
export function closeAction(
  statusCode: number | undefined,
  attempt: number,
  afterRestartRequired: boolean,
  isPaired: boolean,
  replacedInARow: number,
): CloseAction {
  if (statusCode === DisconnectReason.connectionReplaced) {
    if (replacedInARow > REPLACED_RECONNECT_LIMIT) return { type: 'stop' };
    return { type: 'reconnect', delayMs: backoffMs(Math.max(attempt, replacedInARow)) };
  }
  if (statusCode === 402) {
    return { type: 'stop' };
  }

  const delayMs = reconnectDelayMs(statusCode, attempt, afterRestartRequired, isPaired);
  return delayMs === false ? { type: 'logout' } : { type: 'reconnect', delayMs };
}

/** Counts `connectionReplaced` closes until a connection stays open for `stableMs`. */
export class ReplacedStreak {
  private count = 0;
  private openedAt?: number;

  constructor(
    private readonly stableMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  opened() {
    this.openedAt = this.now();
  }

  /** Records a close and returns the 440 closes in a row, this one included. */
  closed(statusCode: number | undefined): number {
    if (this.openedAt !== undefined && this.now() - this.openedAt >= this.stableMs) {
      this.count = 0;
    }
    this.openedAt = undefined;
    if (statusCode === DisconnectReason.connectionReplaced) {
      this.count += 1;
    }
    return this.count;
  }
}

/** Stream errors that WhatsApp Web treats as a logout: code 516 or a `<conflict>` other than `replaced`. */
export function isLogoutStreamError(node: { attrs?: { code?: string | number }; content?: unknown }): boolean {
  if (String(node?.attrs?.code) === '516') {
    return true;
  }

  const children = Array.isArray(node?.content) ? node.content : [];
  return children.some((child) => child?.tag === 'conflict' && child?.attrs?.type !== 'replaced');
}

export type ReconnectLimits = {
  /** Reconnects allowed since the connection last opened; 0 means no limit. */
  MAX_ATTEMPTS: number;
  /** Drops within CIRCUIT_WINDOW_MS that stop automatic reconnects; 0 turns the circuit off. */
  CIRCUIT_MAX_DROPS: number;
  CIRCUIT_WINDOW_MS: number;
  /** A connection open at least this long forgets the earlier drops. */
  STABLE_MS: number;
};

export class ReconnectCircuit {
  private drops: number[] = [];
  private openedAt?: number;

  constructor(
    private readonly limits: ReconnectLimits,
    private readonly now: () => number = Date.now,
  ) {}

  opened() {
    this.openedAt = this.now();
  }

  /** Records a drop and tells whether to reconnect; `attempt` counts from 1 since the last open. */
  allow(attempt: number): 'retry' | 'attemptLimit' | 'circuitOpen' {
    const now = this.now();
    if (this.openedAt !== undefined && now - this.openedAt >= this.limits.STABLE_MS) {
      this.drops = [];
    }
    this.openedAt = undefined;

    if (this.limits.CIRCUIT_MAX_DROPS > 0) {
      this.drops = this.drops.filter((drop) => now - drop < this.limits.CIRCUIT_WINDOW_MS);
      this.drops.push(now);
      if (this.drops.length >= this.limits.CIRCUIT_MAX_DROPS) return 'circuitOpen';
    }

    if (this.limits.MAX_ATTEMPTS > 0 && attempt > this.limits.MAX_ATTEMPTS) return 'attemptLimit';

    return 'retry';
  }
}
