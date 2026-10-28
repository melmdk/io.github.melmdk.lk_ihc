import { IhcApi } from '../../lib/ihc-api';
import type { IhcApiOptions } from '../../lib/ihc-api';
import type { IhcTransport } from '../../lib/ihc-transport';
import { FakeIhc } from './fake-ihc';
import type { FakeIhcOptions } from './fake-ihc';

export const DIMMER = 1001;
export const RELAY = 1002;
export const BUTTON = 2001;

export const CREDENTIALS = { username: 'homey', password: 'secret-pw' };

/** A fake controller with a dimmer, a relay and a push button, all off. */
export function fakeController(options: FakeIhcOptions = {}): FakeIhc {
  return new FakeIhc({
    ...CREDENTIALS,
    resources: {
      [DIMMER]: { type: 'integer', value: 0 },
      [RELAY]: { type: 'boolean', value: false },
      [BUTTON]: { type: 'boolean', value: false },
    },
    ...options,
  });
}

/** An IhcApi logged in to a fresh fake controller. */
export async function connectedApi(
  fakeOptions: FakeIhcOptions = {},
  apiOptions: Omit<IhcApiOptions, 'transport'> = {},
): Promise<{ fake: FakeIhc; api: IhcApi }> {
  const fake = fakeController(fakeOptions);
  const api = new IhcApi({ ...apiOptions, transport: fake.transport });
  api.configure({ url: 'http://10.0.0.1', ...CREDENTIALS });
  if (!(await api.authenticate())) throw new Error('fake login failed');
  return { fake, api };
}

/** Once hold() is called, each login waits until the test answers or fails it. */
export function heldLogins(fake: FakeIhc) {
  const held: Array<{ answer: () => void; fail: (error: Error) => void }> = [];
  let holding = false;
  const transport: IhcTransport = (request) => {
    if (!holding || request.headers.SOAPAction !== 'authenticate') return fake.transport(request);
    return new Promise((resolve, reject) => {
      held.push({ answer: () => resolve(fake.transport(request)), fail: reject });
    });
  };
  const hold = (): void => {
    holding = true;
  };
  return { transport, held, hold };
}
