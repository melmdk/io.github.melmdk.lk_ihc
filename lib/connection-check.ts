'use strict';

import type { IhcApi } from './ihc-api';

/**
 * Whether the batch poll and the health check should start a full reconnect.
 *
 * Waits for a login in progress (a silent re-authentication or connect())
 * instead of treating it as a lost connection: a reconnect during a re-auth
 * stops the notification loop, clears the session cookies and logs in a
 * second time in parallel. When the controller is really down, the login
 * fails and the answer is still true.
 */
export async function needsReconnect(api: Pick<IhcApi, 'ready'>): Promise<boolean> {
  return !(await api.ready());
}
