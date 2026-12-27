import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { IhcValue } from '../lib/ihc-types';
import { AppEnv, createApp } from './helpers/homey-stub';
import {
  BUTTON, CREDENTIALS, DIMMER, RELAY, fakeController,
} from './helpers/setup';
import { delay, until } from './helpers/wait';

const ON: IhcValue = { type: 'boolean', value: true };

/** The app, started against a fake controller behind a real HTTP server. */
async function startedApp(t: TestContext, credentials: Record<string, string> = CREDENTIALS) {
  const fake = fakeController({ maxWaitMs: 20 });
  /** While set, answers to getRuntimeValues wait for it after the controller made them. */
  const gate: { reads: Promise<void> | null } = { reads: null };
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(chunk));
    const answerRequest = async (): Promise<void> => {
      const action = String(req.headers.soapaction);
      const answer = await fake.transport({
        url: '', path: req.url ?? '', headers: { SOAPAction: action, Cookie: req.headers.cookie ?? '' }, body: Buffer.concat(chunks).toString(), timeoutMs: 0,
      });
      if (action === 'getRuntimeValues' && gate.reads) await gate.reads;
      res.writeHead(answer.statusCode, { 'Set-Cookie': answer.setCookies, Connection: 'close' });
      res.end(answer.body);
    };
    req.on('end', () => {
      answerRequest().catch(() => res.destroy());
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const env = new AppEnv({ controllerUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, ...credentials });
  const app = createApp(env);
  t.after(async () => {
    await app.onUninit();
    env.stop();
    fake.close();
    server.close();
  });
  await app.onInit();
  return {
    app, env, fake, gate,
  };
}

test('an old poll answer does not replace a change that was reported while it was under way', async (t) => {
  const {
    app, env, fake, gate,
  } = await startedApp(t);
  const seen: unknown[] = [];
  app.registerDevice('relay', RELAY, (value) => seen.push('value' in value ? value.value : null));
  await until(() => fake.count('waitForResourceValueChanges') > 1 && seen.length > 0, 2000, 'real-time updates');

  let release!: () => void;
  gate.reads = new Promise((resolve) => {
    release = resolve;
  });
  const reads = fake.count('getRuntimeValues');
  app.pollDue = true;
  env.tick(30000);
  await until(() => fake.count('getRuntimeValues') > reads, 2000, 'the poll');
  fake.setValue(RELAY, ON);
  await until(() => seen[seen.length - 1] === true, 2000, 'the change');
  release();
  await delay(50);
  assert.equal(seen[seen.length - 1], true, 'the late poll answer (off) was dropped');
});

test('polling rests while real-time updates work, and runs again after a new login', async (t) => {
  const { app, env, fake } = await startedApp(t);
  app.registerDevice('relay', RELAY, () => undefined);
  await until(() => fake.count('waitForResourceValueChanges') > 1, 2000, 'real-time updates');
  env.tick(30000);
  await delay(30);
  const reads = fake.count('getRuntimeValues');
  env.tick(30000);
  env.tick(30000);
  await delay(30);
  assert.equal(fake.count('getRuntimeValues'), reads, 'no poll while real-time updates work');

  fake.expireSession();
  await until(() => fake.count('authenticate') === 2 && app.pollDue, 2000, 'the new login');
  env.tick(30000);
  await until(() => fake.count('getRuntimeValues') > reads, 2000, 'a poll for changes missed during the login');
});

test('"Set IHC resource value" sends the type the resource has, and fails when it cannot be set', async (t) => {
  const { env, fake } = await startedApp(t);
  await env.run('set_resource_value', { resourceId: RELAY, value: 1 });
  assert.deepEqual(fake.value(RELAY), ON);
  await env.run('set_resource_value', { resourceId: DIMMER, value: 40 });
  assert.deepEqual(fake.value(DIMMER), { type: 'integer', value: 40 });
  await assert.rejects(env.run('set_resource_value', { resourceId: 9999, value: 1 }));
});

test('"Pulse IHC resource" fails when the resource does not exist', async (t) => {
  const { env } = await startedApp(t);
  await env.run('pulse_resource', { resourceId: BUTTON, duration: 50 });
  const failing = assert.rejects(env.run('pulse_resource', { resourceId: 9999, duration: 50 }), /did not accept the press/);
  // Skip the waits between the attempts to release it
  const skipWaits = setInterval(() => env.tick(1000), 5);
  t.after(() => clearInterval(skipWaits));
  await failing;
});

test('new credentials in the settings are used without restarting the app', async (t) => {
  const { app, env } = await startedApp(t, { ...CREDENTIALS, password: 'wrong' });
  assert.equal(app.api.isAuthenticated(), false);
  env.setSetting('password', CREDENTIALS.password);
  env.tick(1000);
  await until(() => app.api.isAuthenticated(), 2000, 'the login with the new password');
});

test('signal and battery reach the devices, and an old battery warning is cleared', async (t) => {
  const { app, env, fake } = await startedApp(t);
  fake.project = '<p><product_airlink id="_0x50" serialnumber="_0x99"><airlink_input id="_0x7d1"/></product_airlink></p>';
  fake.airlink = [{ serial: 0x99, signal: 21, battery: 1 }];
  const signals: number[] = [];
  const battery: boolean[] = [];
  app.registerAirlinkDevice('remote', 0x50, (signal) => signals.push(signal));
  app.registerAirlinkDevice('wired', 0x1234, () => assert.fail('a wired device has no signal'));
  app.registerBatteryDevice('remote', 'Hall / Remote', (low) => battery.push(low));
  env.tick(5000);
  await until(() => signals.length > 0 && battery.length > 0, 2000, 'the status check');
  assert.deepEqual([signals, battery], [[21], [false]]);

  fake.airlink = [{ serial: 0x99, signal: 19, battery: 0 }];
  env.tick(60 * 60 * 1000);
  await until(() => battery.length > 1, 2000, 'the next check');
  assert.deepEqual([signals, battery], [[21, 19], [false, true]]);
  assert.equal(fake.count('getIHCProject'), 1, 'the project is downloaded once');
});

test('a battery is only reported fine again when both the log and the device list could be read', async (t) => {
  const { app, env, fake } = await startedApp(t);
  const battery: boolean[] = [];
  const time = new Date(Date.now() - 60 * 60 * 1000).toISOString().slice(0, 19).replace('T', ' ')
    .replace(/-/g, '.');
  // The project cannot be unpacked: the log must be read all the same
  fake.airlink = [{ serial: 0x99, signal: 21, battery: 1 }];
  fake.userLog = `${time}\tAdvarsel\tSensoren "Hall / Remote" melder lavt batteriniveau.`;
  app.registerAirlinkDevice('remote', 0x50, () => undefined);
  app.registerBatteryDevice('remote', 'Hall / Remote', (low) => battery.push(low));
  const check = async (ms: number): Promise<void> => {
    const logs = fake.count('getUserLog');
    env.tick(ms);
    await until(() => fake.count('getUserLog') > logs, 2000, 'the log to be read');
    await delay(40);
  };
  await check(5000);
  assert.deepEqual(battery, [true]);

  fake.userLog = null;
  await check(60 * 60 * 1000);
  assert.deepEqual(battery, [true], 'the log could not be read: nothing says the battery is fine');

  fake.userLog = '';
  await check(60 * 60 * 1000);
  assert.deepEqual(battery, [true, false]);
});

test('without the wireless service the log alone decides about the battery', async (t) => {
  const { app, env } = await startedApp(t);
  const battery: boolean[] = [];
  app.registerAirlinkDevice('remote', 0x50, () => undefined);
  app.registerBatteryDevice('remote', 'Hall / Remote', (low) => battery.push(low));
  env.tick(5000);
  await until(() => battery.length > 0, 2000, 'the status check');
  assert.deepEqual(battery, [false]);
});
