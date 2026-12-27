'use strict';

export interface ResourceHoldsOptions {
  /** Write a boolean resource; false when the controller did not take it. */
  write: (resourceId: number, on: boolean) => Promise<boolean>;
  sleep: (ms: number) => Promise<void>;
}

const RELEASE_ATTEMPTS = 5;
const RELEASE_RETRY_DELAY = 1000;

/**
 * Holds boolean resources on for a while, like a finger on a push button.
 * A resource left on would be a button that is stuck, so the release is
 * tried several times.
 */
export class ResourceHolds {
  private readonly held = new Set<number>();
  private readonly options: ResourceHoldsOptions;

  constructor(options: ResourceHoldsOptions) {
    this.options = options;
  }

  /** Press, wait and release. Rejects when the press or the release was not taken. */
  async hold(resourceId: number, durationMs: number): Promise<void> {
    if (this.held.has(resourceId)) {
      throw new Error(`IHC resource ${resourceId} is already being held`);
    }
    this.held.add(resourceId);
    try {
      if (!(await this.options.write(resourceId, true))) {
        // Only the answer may have been lost: release it anyway
        const released = await this.release(resourceId);
        throw new Error(`The IHC controller did not accept the press of resource ${resourceId}${released ? '' : ', nor the release'}`);
      }
      await this.options.sleep(durationMs);
      if (!(await this.release(resourceId))) {
        throw new Error(`IHC resource ${resourceId} could not be released`);
      }
    } finally {
      this.held.delete(resourceId);
    }
  }

  /** Release everything that is held (the app stops). */
  async releaseAll(): Promise<void> {
    await Promise.all([...this.held].map((resourceId) => this.options.write(resourceId, false)));
  }

  private async release(resourceId: number): Promise<boolean> {
    for (let attempt = 1; attempt <= RELEASE_ATTEMPTS; attempt++) {
      if (attempt > 1) {
        await this.options.sleep(RELEASE_RETRY_DELAY);
      }
      if (await this.options.write(resourceId, false)) {
        return true;
      }
    }
    return false;
  }
}
