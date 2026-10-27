'use strict';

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
  /** Consecutive errors before giving up (default 5). */
  maxErrors?: number;
  /** Delay function, injectable for tests. */
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Long-polling loop for IHC runtime-value notifications
 */
export class NotificationLoop {
  private running = false;
  private shouldStop = false;
  private readonly maxErrors: number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly options: NotificationLoopOptions) {
    this.maxErrors = options.maxErrors ?? 5;
    this.sleep = options.sleep ?? defaultSleep;
  }

  /**
   * True while a loop is running
   */
  isRunning(): boolean {
    return this.running;
  }

  /**
   * Enable notifications and start polling
   */
  async start(): Promise<void> {
    if (this.running) {
      return;
    }

    this.running = true;
    this.shouldStop = false;
    this.options.log('Starting notification loop for real-time updates');

    const enabled = await this.options.prepare();
    if (!enabled) {
      this.options.log('Notifications not available, relying on batch polling');
      this.running = false;
      return;
    }

    this.run().catch((error) => this.options.error('Notification loop crashed:', error));
  }

  /**
   * Stop the loop
   */
  stop(): void {
    if (this.running) {
      this.options.log('Stopping notification loop');
      this.shouldStop = true;
      // Reset running flag immediately so connect() can start a new loop
      // The old loop will exit on its next iteration when it checks shouldStop
      this.running = false;
    }
  }

  private async run(): Promise<void> {
    let consecutiveErrors = 0;

    while (!this.shouldStop && this.options.shouldRun()) {
      try {
        // Wait for changes (this blocks until changes occur or timeout)
        const changes = await this.options.waitForChanges();

        if (this.shouldStop) break;

        if (changes && changes.length > 0) {
          consecutiveErrors = 0;
          this.options.dispatch(changes);
        } else if (changes === null) {
          // null indicates an error occurred
          consecutiveErrors++;
        } else {
          // Empty array is normal (timeout with no changes)
          consecutiveErrors = 0;
        }
      } catch (error) {
        consecutiveErrors++;
        this.options.error(`Notification loop error (${consecutiveErrors}/${this.maxErrors}):`, error);

        if (consecutiveErrors >= this.maxErrors) {
          this.options.log('Too many notification errors, triggering reconnection');
          break;
        }

        // Wait before retrying
        await this.sleep(5000);

        // Try to re-enable notifications
        if (!this.shouldStop) {
          await this.options.prepare();
        }
      }
    }

    this.running = false;
    this.options.log('Notification loop stopped');

    // Trigger reconnection if we stopped due to errors (not manual stop)
    if (!this.shouldStop && this.options.shouldRun()) {
      this.options.onGiveUp();
    }
  }
}
