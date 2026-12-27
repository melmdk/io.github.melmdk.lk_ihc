import { gzipSync } from 'node:zlib';
import { parseStringPromise } from 'xml2js';
import type { IhcTransport, IhcTransportRequest, IhcTransportResponse } from '../../lib/ihc-transport';
import type { IhcValue, ResourceChange } from '../../lib/ihc-types';

/** How a request fails before it reaches the controller. */
export type FailureKind = 'timeout' | 'network';

export interface FakeIhcOptions {
  username?: string;
  password?: string;
  /** Resources the controller knows, with their current values. */
  resources?: Record<number, IhcValue>;
  /**
   * HTTP status a SOAP fault is sent with. SOAP 1.1 servers answer faults
   * with 500; 200 exercises IhcApi's in-body fault detection.
   */
  faultStatus?: number;
  /**
   * Longest a waitForResourceValueChanges call is held before it answers
   * empty, whatever timeout the client asked for (keeps tests fast).
   */
  maxWaitMs?: number;
}

/** One request as the controller saw it. */
export interface FakeCall {
  action: string;
  /** JSESSIONID the request carried, or null. */
  session: string | null;
}

interface Session {
  id: string;
  expired: boolean;
  /** Runtime-value subscriptions are bound to the session, like the real controller. */
  subscriptions: Set<number>;
  queue: ResourceChange[];
  wake: Array<() => void>;
}

const SOAP_HEAD = '<?xml version=\'1.0\' encoding=\'UTF-8\'?>\n'
  + '<SOAP-ENV:Envelope xmlns:SOAP-ENV="http://schemas.xmlsoap.org/soap/envelope/">\n<SOAP-ENV:Body>\n';
const SOAP_TAIL = '\n</SOAP-ENV:Body>\n</SOAP-ENV:Envelope>\n';
const NS = 'xmlns:ns1="utcs" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"';

function envelope(body: string): string {
  return `${SOAP_HEAD}${body}${SOAP_TAIL}`;
}

/** WSResourceValue XML as the controller (and ihcsdk's parser) has it. */
function valueXml(value: IhcValue): string {
  const ns = 'xmlns:ns2="utcs.values"';
  switch (value.type) {
    case 'boolean':
      return `<ns1:value ${ns} xsi:type="ns2:WSBooleanValue"><ns2:value>${value.value}</ns2:value></ns1:value>`;
    case 'integer':
      return `<ns1:value ${ns} xsi:type="ns2:WSIntegerValue"><ns2:integer>${value.value}</ns2:integer></ns1:value>`;
    case 'float':
      return `<ns1:value ${ns} xsi:type="ns2:WSFloatingPointValue"><ns2:floatingPointValue>${value.value}</ns2:floatingPointValue></ns1:value>`;
    default:
      return `<ns1:value ${ns} xsi:type="ns2:WSEnumValue"><ns2:definitionTypeID>${value.definitionTypeID}</ns2:definitionTypeID>`
        + `<ns2:enumValueID>${value.enumValueID}</ns2:enumValueID><ns2:enumName>${value.enumName}</ns2:enumName></ns1:value>`;
  }
}

function envelopeItem(resourceId: number, value: IhcValue): string {
  return `<ns1:arrayItem xsi:type="ns1:WSResourceValueEnvelope">${valueXml(value)}`
    + `<ns1:typeString/><ns1:resourceID>${resourceId}</ns1:resourceID><ns1:isValueRuntime>true</ns1:isValueRuntime></ns1:arrayItem>`;
}

/** Parse a WSResourceValue the client sent (setResourceValue1/value). */
function parseSentValue(node: Record<string, string> | undefined): IhcValue | null {
  if (!node) return null;
  if (node.integer !== undefined) return { type: 'integer', value: parseInt(node.integer, 10) };
  if (node.floatingPointValue !== undefined) return { type: 'float', value: parseFloat(node.floatingPointValue) };
  if (node.value !== undefined) return { type: 'boolean', value: node.value === 'true' };
  return null;
}

function asList(node: unknown): string[] {
  if (node === undefined || node === null || node === '') return [];
  return (Array.isArray(node) ? node : [node]).map(String);
}

function sameValue(a: IhcValue | undefined, b: IhcValue): boolean {
  return a !== undefined && JSON.stringify(a) === JSON.stringify(b);
}

/**
 * In-memory IHC controller speaking the SOAP actions IhcApi uses.
 *
 * Sessions are JSESSIONID cookies; `authenticate` always opens a new session,
 * and notification subscriptions are stored per session. A request with an
 * unknown or expired session gets a SOAP fault. Response shapes follow what
 * ihcsdk (ref/PythonIhcSdk) and IhcApi's parsers read.
 */
export class FakeIhc {
  readonly calls: FakeCall[] = [];
  /** Wireless devices getDetectedDeviceList answers; null: the controller has no such service. */
  airlink: Array<{ serial: number; signal: number; battery: number; detected?: boolean }> | null = null;
  /** Project XML getIHCProject answers. */
  project = '';
  /** Text of the user log; null: reading it fails. */
  userLog: string | null = '';
  private readonly username: string;
  private readonly password: string;
  private readonly faultStatus: number;
  private readonly maxWaitMs: number;
  private readonly values = new Map<number, IhcValue>();
  private readonly sessions = new Map<string, Session>();
  private readonly failures: Array<{ action: string; kind: FailureKind }> = [];
  private readonly scripted: Array<{ action: string; body: string }> = [];
  private sessionCounter = 0;
  private authGate: Promise<void> | null = null;
  private unreachable = false;

  /** Pass to `new IhcApi({ transport })`. */
  readonly transport: IhcTransport = (request) => this.handle(request);

  constructor(options: FakeIhcOptions = {}) {
    this.username = options.username ?? 'homey';
    this.password = options.password ?? 'secret-pw';
    this.faultStatus = options.faultStatus ?? 500;
    this.maxWaitMs = options.maxWaitMs ?? 25;
    for (const [id, value] of Object.entries(options.resources ?? {})) {
      this.values.set(Number(id), value);
    }
  }

  /** Current value of a resource. */
  value(resourceId: number): IhcValue | undefined {
    return this.values.get(resourceId);
  }

  /** Number of requests seen for a SOAP action. */
  count(action: string): number {
    return this.calls.filter((call) => call.action === action).length;
  }

  /** Id of the most recently opened session. */
  get latestSession(): string | undefined {
    return [...this.sessions.keys()].pop();
  }

  /** Resources subscribed in a session (default: the latest). */
  subscriptions(sessionId = this.latestSession): number[] {
    const session = sessionId ? this.sessions.get(sessionId) : undefined;
    return session ? [...session.subscriptions].sort((a, b) => a - b) : [];
  }

  /** Expire a session (default: the latest), as the controller does on timeout or restart. */
  expireSession(sessionId = this.latestSession): void {
    const session = sessionId ? this.sessions.get(sessionId) : undefined;
    if (!session) throw new Error('No session to expire');
    session.expired = true;
    this.wake(session);
  }

  /** Fail the next `count` requests for `action` ('*' = any action) before they reach the controller. */
  failNext(action: string, kind: FailureKind, count = 1): void {
    for (let i = 0; i < count; i++) this.failures.push({ action, kind });
  }

  /**
   * Answer the next `count` requests for `action` with this SOAP body and HTTP 200,
   * whatever the session (malformed answers, SOAP faults sent with HTTP 200).
   */
  answerNext(action: string, body: string, count = 1): void {
    for (let i = 0; i < count; i++) this.scripted.push({ action, body });
  }

  /** Every request fails with a network error until called with false. */
  setUnreachable(unreachable: boolean): void {
    this.unreachable = unreachable;
  }

  /** Hold authenticate answers until the returned function is called. */
  holdAuthentication(): () => void {
    let release!: () => void;
    this.authGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    return () => {
      this.authGate = null;
      release();
    };
  }

  /** Change a resource on the controller (wall switch, button press, ...). */
  setValue(resourceId: number, value: IhcValue): void {
    const changed = !sameValue(this.values.get(resourceId), value);
    this.values.set(resourceId, value);
    if (!changed) return;
    for (const session of this.sessions.values()) {
      if (!session.expired && session.subscriptions.has(resourceId)) {
        session.queue.push({ resourceId, value });
        this.wake(session);
      }
    }
  }

  /** Answer every held long-poll now (call at the end of a test). */
  close(): void {
    for (const session of this.sessions.values()) this.wake(session);
  }

  private wake(session: Session): void {
    const waiting = session.wake.splice(0);
    for (const resolve of waiting) resolve();
  }

  private takeFailure(action: string): FailureKind | null {
    if (this.unreachable) return 'network';
    const index = this.failures.findIndex((f) => f.action === action || f.action === '*');
    if (index < 0) return null;
    return this.failures.splice(index, 1)[0].kind;
  }

  private async handle(request: IhcTransportRequest): Promise<IhcTransportResponse> {
    const action = String(request.headers.SOAPAction ?? '');
    const cookie = String(request.headers.Cookie ?? '');
    const sessionId = /(?:^|;\s*)JSESSIONID=([^;]+)/.exec(cookie)?.[1] ?? null;
    this.calls.push({ action, session: sessionId });

    const failure = this.takeFailure(action);
    if (failure === 'timeout') throw new Error('Request timeout');
    if (failure === 'network') {
      throw Object.assign(new Error('connect ECONNREFUSED 10.0.0.1:80'), { code: 'ECONNREFUSED' });
    }

    const scriptedIndex = this.scripted.findIndex((answer) => answer.action === action);
    if (scriptedIndex >= 0) return this.ok(this.scripted.splice(scriptedIndex, 1)[0].body);

    const doc = await parseStringPromise(request.body, {
      explicitArray: false,
      ignoreAttrs: true,
      tagNameProcessors: [(name: string) => name.replace(/^.*:/, '')],
    });
    const body = doc?.Envelope?.Body ?? {};

    if (action === 'authenticate') return this.authenticate(body.authenticate1 ?? {});

    const session = sessionId ? this.sessions.get(sessionId) : undefined;
    if (!session || session.expired) return this.fault();

    switch (action) {
      case 'enableRuntimeValueNotifications': {
        const ids = asList(body.enableRuntimeValueNotifications1?.arrayItem).map(Number);
        ids.forEach((id) => session.subscriptions.add(id));
        const items = ids.filter((id) => this.values.has(id)).map((id) => envelopeItem(id, this.values.get(id)!));
        return this.ok(`<ns1:enableRuntimeValueNotifications2 ${NS}>${items.join('')}</ns1:enableRuntimeValueNotifications2>`);
      }
      case 'waitForResourceValueChanges':
        return this.waitForChanges(session, Number(body.waitForResourceValueChanges1?.waitTimeoutInSeconds ?? 10));
      case 'setResourceValue': {
        const id = Number(body.setResourceValue1?.resourceID);
        const value = parseSentValue(body.setResourceValue1?.value);
        const known = this.values.has(id) && value !== null;
        if (known) this.setValue(id, value);
        return this.ok(`<ns1:setResourceValue2 ${NS} xsi:type="xsd:boolean">${known}</ns1:setResourceValue2>`);
      }
      case 'getRuntimeValue': {
        const id = Number(body.getRuntimeValue1?.resourceID);
        const value = this.values.get(id);
        if (!value) return this.fault('Resource not found');
        return this.ok(`<ns1:getRuntimeValue2 ${NS} xsi:type="ns1:WSResourceValueEnvelope">${valueXml(value)}`
          + `<ns1:typeString/><ns1:resourceID>${id}</ns1:resourceID><ns1:isValueRuntime>true</ns1:isValueRuntime></ns1:getRuntimeValue2>`);
      }
      case 'getRuntimeValues': {
        const ids = asList(body.getRuntimeValues1?.arrayItem).map(Number).filter((id) => this.values.has(id));
        const items = ids.map((id) => envelopeItem(id, this.values.get(id)!));
        return this.ok(`<ns1:getRuntimeValues2 ${NS}>${items.join('')}</ns1:getRuntimeValues2>`);
      }
      case 'getSystemInfo':
        return this.ok(`<ns1:getSystemInfo1 ${NS}><ns1:uptime>123456</ns1:uptime><ns1:serialNumber>FAKE0001</ns1:serialNumber>`
          + '<ns1:brand>LK</ns1:brand><ns1:version>3.3.8</ns1:version><ns1:hwRevision>6</ns1:hwRevision>'
          + '<ns1:swDate>2020-01-01T00:00:00Z</ns1:swDate></ns1:getSystemInfo1>');
      case 'getUserLog':
        if (this.userLog === null) return this.fault('Log not available');
        return this.ok(`<ns1:getUserLog4 ${NS}><ns1:data>${Buffer.from(this.userLog || '\n').toString('base64')}</ns1:data></ns1:getUserLog4>`);
      case 'getIHCProject':
        if (!this.project) return this.ok(`<ns1:getIHCProject1 ${NS}><ns1:data>bm90IGd6aXA=</ns1:data></ns1:getIHCProject1>`);
        return this.ok(`<ns1:getIHCProject1 ${NS}><ns1:data>${gzipSync(Buffer.from(this.project, 'latin1')).toString('base64')}</ns1:data></ns1:getIHCProject1>`);
      case 'getDetectedDeviceList': {
        if (!this.airlink) return this.fault('Unsupported action');
        const items = this.airlink.map((device) => `<ns1:arrayItem xsi:type="ns1:WSRFDevice"><ns1:batteryLevel>${device.battery}</ns1:batteryLevel>`
          + `<ns1:signalStrength>${device.signal}</ns1:signalStrength><ns1:deviceType>2056</ns1:deviceType>`
          + `<ns1:serialNumber>${device.serial}</ns1:serialNumber><ns1:version>1</ns1:version><ns1:detected>${device.detected ?? true}</ns1:detected></ns1:arrayItem>`);
        return this.ok(`<ns1:getDetectedDeviceList1 ${NS}>${items.join('\n')}</ns1:getDetectedDeviceList1>`);
      }
      default:
        return this.fault(`Unsupported action ${action}`);
    }
  }

  private async authenticate(node: Record<string, string>): Promise<IhcTransportResponse> {
    if (this.authGate) await this.authGate;
    const ok = node.username === this.username && node.password === this.password;
    let setCookies: string[] = [];
    if (ok) {
      this.sessionCounter += 1;
      const id = `fake-session-${this.sessionCounter}`;
      this.sessions.set(id, {
        id, expired: false, subscriptions: new Set(), queue: [], wake: [],
      });
      setCookies = [`JSESSIONID=${id}; Path=/`];
    }
    return {
      ...this.ok(`<ns1:authenticate2 ${NS} xsi:type="ns1:WSAuthenticationData">`
        + `<ns1:loginWasSuccessful>${ok}</ns1:loginWasSuccessful></ns1:authenticate2>`),
      setCookies,
    };
  }

  private async waitForChanges(session: Session, timeoutSeconds: number): Promise<IhcTransportResponse> {
    if (session.queue.length === 0) {
      await new Promise<void>((resolve) => {
        const pending: { timer?: NodeJS.Timeout } = {};
        const wake = (): void => {
          clearTimeout(pending.timer);
          session.wake = session.wake.filter((fn) => fn !== wake);
          resolve();
        };
        pending.timer = setTimeout(wake, Math.min(timeoutSeconds * 1000, this.maxWaitMs));
        session.wake.push(wake);
      });
    }
    if (session.expired) return this.fault();
    const changes = session.queue.splice(0);
    // An empty answer carries a whitespace-only arrayItem (IhcApi.waitForChanges notes this shape).
    const items = changes.length > 0
      ? changes.map((change) => envelopeItem(change.resourceId, change.value)).join('')
      : '<ns1:arrayItem>\n</ns1:arrayItem>';
    return this.ok(`<ns1:waitForResourceValueChanges2 ${NS}>${items}</ns1:waitForResourceValueChanges2>`);
  }

  private ok(body: string): IhcTransportResponse {
    return {
      statusCode: 200, statusMessage: 'OK', setCookies: [], body: envelope(body),
    };
  }

  private fault(message = 'Session is not authenticated'): IhcTransportResponse {
    return {
      statusCode: this.faultStatus,
      statusMessage: this.faultStatus === 200 ? 'OK' : 'Internal Server Error',
      setCookies: [],
      body: envelope(`<SOAP-ENV:Fault><faultcode>SOAP-ENV:Client</faultcode><faultstring>${message}</faultstring></SOAP-ENV:Fault>`),
    };
  }
}
