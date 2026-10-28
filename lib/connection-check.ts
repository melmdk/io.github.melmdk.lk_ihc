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

/**
 * Gate for app code that needs the controller session (device registration,
 * the batch poll, the health check). Waits for every login in progress like
 * needsReconnect() and resolves true when the session is usable. Otherwise it
 * calls `reconnect` (the app's single reconnect, see ReconnectScheduler) and
 * resolves false.
 */
export async function ensureConnected(api: Pick<IhcApi, 'ready'>, reconnect: () => void): Promise<boolean> {
  if (await needsReconnect(api)) {
    reconnect();
    return false;
  }
  return true;
}
