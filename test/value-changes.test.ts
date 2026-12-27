import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ValueChanges } from '../lib/value-changes';
import type { IhcValue } from '../lib/ihc-types';

const ON: IhcValue = { type: 'boolean', value: true };
const OFF: IhcValue = { type: 'boolean', value: false };

test('a change reported while a read is under way is newer than the read', () => {
  const changes = new ValueChanges();
  changes.record([{ resourceId: 1, value: OFF }]);
  const mark = changes.mark();
  changes.record([{ resourceId: 1, value: ON }]);

  assert.deepEqual(changes.since(mark, 1), ON);
  assert.equal(changes.since(mark, 2), undefined, 'another resource is not affected');
});

test('a change from before the read does not replace what was read', () => {
  const changes = new ValueChanges();
  changes.record([{ resourceId: 1, value: ON }]);
  assert.equal(changes.since(changes.mark(), 1), undefined);
});
