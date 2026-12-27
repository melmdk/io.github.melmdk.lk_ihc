'use strict';

import type { IhcValue, ResourceChange } from './ihc-types';

/**
 * Remembers the last change the controller reported for each resource, so that
 * the answer to a read can be compared with changes reported while the read
 * was under way: those are newer than what was read.
 */
export class ValueChanges {
  private count = 0;
  private readonly latest = new Map<number, { count: number; value: IhcValue }>();

  record(changes: ResourceChange[]): void {
    for (const { resourceId, value } of changes) {
      this.count += 1;
      this.latest.set(resourceId, { count: this.count, value });
    }
  }

  /** Take a mark before a read; pass it to since() when the answer is there. */
  mark(): number {
    return this.count;
  }

  /** The value reported for a resource after the mark, or undefined. */
  since(mark: number, resourceId: number): IhcValue | undefined {
    const change = this.latest.get(resourceId);
    return change && change.count > mark ? change.value : undefined;
  }
}
