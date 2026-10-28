'use strict';

/** What the timer functions return (NodeJS.Timeout for Homey's timers). */
export type TimerHandle = unknown;

/**
 * What the reconnect scheduler needs from the app
 */
export interface ReconnectSchedulerOptions {
  /** One connect attempt; resolves true when connected. A rejection counts as a failed attempt. */
  connect: () => Promise<boolean>;
  /** Timer functions; the app passes this.homey.setInterval/clearInterval. */
  setInterval: (callback: () => void, ms: number) => TimerHandle;
  clearInterval: (handle: TimerHandle) => void;
  log: (...args: unknown[]) => void;
  error: (...args: unknown[]) => void;
  /** Delay between retries after the first attempt fails (default 30 s). */
  intervalMs?: number;
}

const DEFAULT_INTERVAL_MS = 30000;

/**
 * Runs at most one reconnect at a time.
 *
 * start() marks a reconnect as running at once (before the first attempt
 * answers), so a second trigger in the meantime is ignored. After a failed
 * attempt it retries on one interval until an attempt connects or stop() is
 * called; a retry tick is skipped while the previous attempt is still running.
 */
export class ReconnectScheduler {
  private active = false;
  private attempting = false;
  private timer: TimerHandle | null = null;
  private readonly intervalMs: number;

  constructor(private readonly options: ReconnectSchedulerOptions) {
    this.intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS;
  }

  /**
   * True from start() until an attempt connects or stop() is called
   */
  isActive(): boolean {
    return this.active;
  }

  /**
   * Start reconnecting with an immediate attempt.
   * Returns false, and does nothing, when a reconnect is already running.
   */
  start(): boolean {
    if (this.active) {
      return false;
    }
    this.active = true;
    this.attempt();
    return true;
  }

  /**
   * Stop reconnecting: clears the retry interval; an attempt in flight
   * schedules nothing when it ends.
   */
  stop(): void {
    this.active = false;
    this.clearTimer();
  }

  private attempt(): void {
    // An attempt still running from before a stop() answers for this start() too
    if (!this.active || this.attempting) {
      return;
    }
    this.attempting = true;
    this.runAttempt()
      .catch((error) => this.options.error('Reconnect scheduling failed:', error))
      .finally(() => {
        this.attempting = false;
      });
  }

  private async runAttempt(): Promise<void> {
    let connected: boolean;
    try {
      connected = await this.options.connect();
    } catch (error) {
      this.options.error('Reconnect attempt failed:', error);
      connected = false;
    }

    // Stopped while the attempt ran (onUninit, or connect() succeeded and called stop())
    if (!this.active) {
      return;
    }
    if (connected) {
      this.stop();
      return;
    }
    if (this.timer === null) {
      this.options.log(`Reconnect failed, will retry every ${this.intervalMs / 1000}s`);
      this.scheduleRetries();
    }
  }

  private scheduleRetries(): void {
    // Never overwrite a live interval: it would keep running with nothing to clear it
    this.clearTimer();
    this.timer = this.options.setInterval(() => {
      if (this.attempting) {
        return;
      }
      this.options.log('Attempting to reconnect to IHC controller...');
      this.attempt();
    }, this.intervalMs);
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      this.options.clearInterval(this.timer);
      this.timer = null;
    }
  }
}
