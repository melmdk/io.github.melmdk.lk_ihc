'use strict';

import { DEFAULTS } from './constants';
import type { ResourceChange } from './ihc-types';

/**
 * What the notification loop needs from the app
 */
export interface NotificationLoopOptions {
  /** One long-poll: changes, [] when nothing changed, null on error. */
  waitForChanges: () => Promise<ResourceChange[] | null>;
  /** Hand changes to the registered devices. */
  dispatch: (changes: ResourceChange[]) => void;
  /** Enable notifications before polling; false means notifications are not available. */
  prepare: () => Promise<boolean>;
  /** The loop keeps polling while this holds (devices are registered). */
  shouldRun: () => boolean;
  /** Called when the loop gives up on its own; the app reconnects. */
  onGiveUp: () => void;
  log: (...args: unknown[]) => void;
  error: (...args: unknown[]) => void;
  /** Consecutive failed polls before giving up (default DEFAULTS.NOTIFICATION_MAX_ERRORS). */
  maxErrors?: number;
  /** Delay function, injectable for tests. */
  sleep?: (ms: number) => Promise<void>;
}

// eslint-disable-next-line homey-app/global-timers -- lib code has no Homey instance; the backoff delay settles on its own and a stopped loop exits after it
const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Long-polling loop for IHC runtime-value notifications.
 *
 * Each start() begins a new generation; stop() and a newer start() make the
 * running generation stale, and a stale loop exits as soon as it notices,
 * without dispatching. A new loop waits for the previous loop's in-flight
 * long-poll before its first poll, so two polls never overlap.
 */
export class NotificationLoop {
  private generation = 0;
  /** Generation of the running loop, or null when stopped */
  private activeGeneration: number | null = null;
  /** The last long-poll of the current loop was answered */
  private healthy = false;
  /** The last long-poll any generation started */
  private lastPoll: Promise<unknown> = Promise.resolve();
  private readonly maxErrors: number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly options: NotificationLoopOptions) {
    this.maxErrors = options.maxErrors ?? DEFAULTS.NOTIFICATION_MAX_ERRORS;
    this.sleep = options.sleep ?? defaultSleep;
  }

  /**
   * True while a loop generation is current
   */
  isRunning(): boolean {
    return this.activeGeneration !== null;
  }

  /**
   * True while changes arrive through the loop: it runs and its last long-poll was answered
   */
  isHealthy(): boolean {
    return this.isRunning() && this.healthy;
  }

  /**
   * Enable notifications and start polling in a new generation.
   * A loop that is still running is superseded.
   */
  start(): void {
    this.generation += 1;
    const generation = this.generation;
    this.activeGeneration = generation;
    this.healthy = false;
    this.options.log('Starting notification loop for real-time updates');
    this.run(generation).catch((error) => this.options.error('Notification loop crashed:', error));
  }

  /**
   * Stop the loop; it exits as soon as its in-flight poll or backoff ends
   */
  stop(): void {
    if (this.activeGeneration !== null) {
      this.options.log('Stopping notification loop');
      this.generation += 1;
      this.activeGeneration = null;
    }
  }

  private isCurrent(generation: number): boolean {
    return this.activeGeneration === generation;
  }

  private backoffMs(consecutiveErrors: number): number {
    return Math.min(
      DEFAULTS.NOTIFICATION_BACKOFF_INITIAL * 2 ** (consecutiveErrors - 1),
      DEFAULTS.NOTIFICATION_BACKOFF_MAX,
    );
  }

  private async run(generation: number): Promise<void> {
    const enabled = await this.options.prepare();
    if (!this.isCurrent(generation)) {
      return;
    }
    if (!enabled) {
      this.options.log('Notifications not available, relying on batch polling');
      this.activeGeneration = null;
      return;
    }

    let consecutiveErrors = 0;
    let gaveUp = false;

    while (this.isCurrent(generation) && this.options.shouldRun()) {
      // A superseded loop may still have a long-poll in flight: never overlap it
      await this.lastPoll;
      if (!this.isCurrent(generation)) break;

      const poll = this.options.waitForChanges();
      this.lastPoll = poll.catch(() => null);
      let changes: ResourceChange[] | null;
      try {
        changes = await poll;
      } catch (error) {
        this.options.error('Notification poll threw:', error);
        changes = null;
      }

      // Stopped or superseded while waiting: exit without dispatching
      if (!this.isCurrent(generation)) break;

      this.healthy = changes !== null;
      if (changes === null) {
        // null indicates an error occurred
        consecutiveErrors++;
        if (consecutiveErrors >= this.maxErrors) {
          this.options.log(`Too many notification errors (${consecutiveErrors}/${this.maxErrors}), triggering reconnection`);
          gaveUp = true;
          break;
        }
        const delayMs = this.backoffMs(consecutiveErrors);
        this.options.error(`Notification poll failed (${consecutiveErrors}/${this.maxErrors}), retrying in ${delayMs / 1000}s`);
        await this.sleep(delayMs);
        continue;
      }

      // Empty array is normal (timeout with no changes)
      consecutiveErrors = 0;
      if (changes.length > 0) {
        this.options.dispatch(changes);
      }
    }

    const wasCurrent = this.isCurrent(generation);
    if (wasCurrent) {
      this.activeGeneration = null;
    }
    this.options.log('Notification loop stopped');

    if (gaveUp && wasCurrent) {
      this.options.onGiveUp();
    }
  }
}
