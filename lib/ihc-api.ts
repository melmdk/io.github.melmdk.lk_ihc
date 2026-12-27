'use strict';

import { parseStringPromise } from 'xml2js';
import {
  ENDPOINTS, NAMESPACES, DEFAULTS, RETRY_STATUS_CODES,
} from './constants';
import type {
  IhcConfig, IhcValue, ResourceChange, SystemInfo,
} from './ihc-types';
import { httpTransport } from './ihc-transport';
import type { IhcTransport } from './ihc-transport';
import type { AirlinkReading } from './airlink';

/**
 * Where IhcApi reports re-authentication (the app passes this.log/this.error)
 */
export interface IhcLogger {
  log: (...args: unknown[]) => void;
  error: (...args: unknown[]) => void;
}

/**
 * Optional collaborators for IhcApi
 */
export interface IhcApiOptions {
  /** HTTP transport; defaults to plain http/https. Tests inject a fake controller. */
  transport?: IhcTransport;
  /** Logger for re-authentication events; silent by default. */
  logger?: IhcLogger;
  /** Called when notifications were (re-)enabled: changes before that may have been missed. */
  onSubscribed?: () => void;
}

const SILENT_LOGGER: IhcLogger = { log: () => undefined, error: () => undefined };

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * IHC Controller SOAP API Client
 *
 * Runtime-value notification subscriptions are bound to the controller
 * session. Every login opens a new session, so IhcApi remembers the
 * subscribed resources and re-enables them after every (re)authentication,
 * like ihcsdk's IHCController.authenticate().
 */
export class IhcApi {
  private config: IhcConfig | null = null;
  private cookies: string[] = [];
  private authenticated = false;
  private reauthPromise: Promise<boolean> | null = null;
  /** authenticate() call in progress (connect), so ready() can wait for it */
  private loginPromise: Promise<boolean> | null = null;
  private readonly transport: IhcTransport;
  private readonly logger: IhcLogger;
  private readonly onSubscribed: () => void;
  /** Resources to keep subscribed across sessions */
  private notificationResources = new Set<number>();
  /** Set when re-subscribing after a login failed; waitForChanges retries it */
  private resubscribePending = false;
  /** The last long-poll failed and re-authenticated; cleared by a long-poll that works */
  private longPollReauthenticated = false;

  constructor(options: IhcApiOptions = {}) {
    this.transport = options.transport ?? httpTransport;
    this.logger = options.logger ?? SILENT_LOGGER;
    this.onSubscribed = options.onSubscribed ?? (() => undefined);
  }

  /**
   * Build SOAP envelope
   */
  private buildSoapEnvelope(body: string): string {
    return `<?xml version="1.0" encoding="UTF-8"?>
<s:Envelope xmlns:s="${NAMESPACES.SOAP_ENV}"
  xmlns:xsd="${NAMESPACES.XSD}"
  xmlns:xsi="${NAMESPACES.XSI}">
  <s:Body>${body}</s:Body>
</s:Envelope>`;
  }

  /**
   * Build value XML based on type
   */
  private buildValueXml(value: IhcValue): string {
    const ns = NAMESPACES.UTCS_VALUES;
    switch (value.type) {
      case 'boolean':
        return `<value xsi:type="a:WSBooleanValue" xmlns:a="${ns}"><a:value>${value.value}</a:value></value>`;
      case 'integer':
        return `<value xsi:type="a:WSIntegerValue" xmlns:a="${ns}"><a:integer>${value.value}</a:integer></value>`;
      case 'float':
        return `<value xsi:type="a:WSFloatingPointValue" xmlns:a="${ns}"><a:floatingPointValue>${value.value.toFixed(2)}</a:floatingPointValue></value>`;
      case 'enum':
        return `<value xsi:type="a:WSEnumValue" xmlns:a="${ns}"><a:definitionTypeID>${value.definitionTypeID}</a:definitionTypeID>`
          + `<a:enumValueID>${value.enumValueID}</a:enumValueID><a:enumName>${value.enumName}</a:enumName></value>`;
      default:
        throw new Error(`Unknown value type: ${(value as IhcValue).type}`);
    }
  }

  /**
   * Make HTTP request to IHC controller
   */
  private async request(endpoint: string, action: string, body: string, retries: number = DEFAULTS.RETRY_ATTEMPTS): Promise<string> {
    if (!this.config) {
      throw new Error('IHC API not configured');
    }

    const url = new URL(this.config.url);
    const response = await this.transport({
      url: this.config.url,
      path: endpoint,
      headers: {
        Host: url.host,
        'Content-Type': 'text/xml; charset=UTF-8',
        'Content-Length': Buffer.byteLength(body),
        'Cache-Control': 'no-cache',
        SOAPAction: action,
        ...(this.cookies.length > 0 && { Cookie: this.cookies.join('; ') }),
      },
      body,
      timeoutMs: DEFAULTS.REQUEST_TIMEOUT,
    });

    // Store cookies from response
    if (response.setCookies.length > 0) {
      this.cookies = response.setCookies.map((c) => c.split(';')[0]);
    }

    // Check for retry-able status codes
    if (RETRY_STATUS_CODES.includes(response.statusCode) && retries > 0) {
      // eslint-disable-next-line homey-app/global-timers -- lib code has no Homey instance; a 200 ms delay that settles on its own
      await new Promise((resolve) => setTimeout(resolve, DEFAULTS.RETRY_DELAY));
      return this.request(endpoint, action, body, retries - 1);
    }

    if (response.statusCode !== 200) {
      throw new Error(`HTTP ${response.statusCode}: ${response.statusMessage}`);
    }

    return response.body;
  }

  /**
   * Parse SOAP response and extract body content
   */
  private async parseSoapResponse(xml: string): Promise<any> {
    const result = await parseStringPromise(xml, {
      explicitArray: false,
      ignoreAttrs: true, // Ignore attributes for simpler parsing
      tagNameProcessors: [(name) => name.replace(/^.*:/, '')], // Remove namespace prefixes
    });
    return result?.Envelope?.Body;
  }

  /**
   * Check if response indicates session expiry
   */
  private isSessionExpired(xml: string): boolean {
    const lowerXml = xml.toLowerCase();
    // Check for common session expiry indicators in SOAP faults
    return lowerXml.includes('unable to retrieve method')
           || lowerXml.includes('session expired')
           || lowerXml.includes('not authenticated')
           || lowerXml.includes('login required')
           || lowerXml.includes('unauthorized')
           || /<(?:[\w-]+:)?fault[\s>]/.test(lowerXml) // the element: names and data can contain "default"
           || lowerXml.includes('invalid session');
  }

  /**
   * Re-authenticate, coalescing concurrent attempts into a single login.
   * The shared promise covers the login AND re-enabling notifications, so
   * every waiting caller retries on a session that is subscribed again.
   * A login already in progress (authenticate(), from connect()) is joined
   * instead of starting a second one in parallel.
   */
  private reauthenticate(reason: string): Promise<boolean> {
    if (!this.reauthPromise && this.loginPromise) {
      return this.loginPromise;
    }
    if (!this.reauthPromise) {
      this.authenticated = false;
      this.reauthPromise = this.loginAndResubscribe(reason).finally(() => {
        this.reauthPromise = null;
      });
    }
    return this.reauthPromise;
  }

  /**
   * Make authenticated request with auto re-authentication on session expiry,
   * SOAP faults, timeouts and HTTP errors. Retries once after re-authenticating,
   * unless `retry` is false: then it resolves null after a successful
   * re-authentication and the caller decides what to do next.
   * Throws when the re-authentication fails.
   */
  private authenticatedRequest(endpoint: string, action: string, body: string): Promise<string>;
  private authenticatedRequest(endpoint: string, action: string, body: string, options: { retry: false }): Promise<string | null>;
  private async authenticatedRequest(
    endpoint: string,
    action: string,
    body: string,
    options: { retry?: boolean } = {},
  ): Promise<string | null> {
    let reason: string;
    try {
      const response = await this.request(endpoint, action, body);
      if (!this.isSessionExpired(response)) {
        return response;
      }
      reason = `${action}: SOAP fault`;
    } catch (error) {
      if (!this.config) {
        throw error;
      }
      reason = `${action}: ${errorMessage(error)}`;
    }

    if (!(await this.reauthenticate(reason))) {
      throw new Error('Re-authentication failed');
    }
    if (options.retry === false) {
      return null;
    }
    return this.request(endpoint, action, body);
  }

  /**
   * Configure the API client
   */
  configure(config: IhcConfig): void {
    this.config = config;
    this.cookies = [];
    this.authenticated = false;
  }

  /**
   * Check if authenticated
   */
  isAuthenticated(): boolean {
    return this.authenticated;
  }

  /**
   * Wait for every login in progress (silent re-authentications and
   * authenticate()) and resolve true if authenticated afterwards. Command
   * paths use this instead of isAuthenticated(), so a command arriving during
   * a re-auth waits for it instead of failing.
   */
  async ready(): Promise<boolean> {
    let pending = this.reauthPromise ?? this.loginPromise;
    while (pending) {
      await pending.catch(() => false);
      const next = this.reauthPromise ?? this.loginPromise;
      // A login that started or was queued while we waited (e.g. connect() behind a re-auth)
      pending = next === pending ? null : next;
    }
    return this.authenticated;
  }

  /**
   * Authenticate with IHC controller.
   * A login opens a new session, so the resources registered through
   * enableNotifications() are re-enabled on it.
   * A silent re-authentication in progress finishes first, whatever its
   * outcome: this login then comes last, so a stale re-auth that fails late
   * can't mark the new session as lost.
   */
  async authenticate(): Promise<boolean> {
    const previous = this.reauthPromise;
    const attempt = previous
      ? previous.catch(() => false).then(() => this.loginAndResubscribe())
      : this.loginAndResubscribe();
    this.loginPromise = attempt;
    try {
      return await attempt;
    } finally {
      if (this.loginPromise === attempt) {
        this.loginPromise = null;
      }
    }
  }

  /**
   * Log in and re-enable notifications on the new session.
   * `reason` is set for silent re-authentication and is logged.
   */
  private async loginAndResubscribe(reason?: string): Promise<boolean> {
    let loggedIn: boolean;
    try {
      loggedIn = await this.login();
    } catch (error) {
      if (reason) {
        this.logger.error(`Re-authentication with IHC controller failed (reason: ${reason}): ${errorMessage(error)}`);
      }
      throw error;
    }

    if (!loggedIn) {
      if (reason) {
        this.logger.error(`Re-authentication with IHC controller failed (reason: ${reason}): login rejected`);
      }
      return false;
    }

    if (reason) {
      this.logger.log(`Re-authenticated with IHC controller (reason: ${reason})`);
    }
    await this.resubscribe();
    return true;
  }

  /**
   * Re-enable notifications for the remembered resources on the current session.
   * Uses the raw request: it runs inside a re-authentication and must not start another.
   * On failure the next waitForChanges() retries it.
   */
  private async resubscribe(): Promise<void> {
    const resourceIds = [...this.notificationResources];
    if (resourceIds.length === 0) {
      return;
    }

    try {
      const response = await this.request(
        ENDPOINTS.RESOURCE_INTERACTION,
        'enableRuntimeValueNotifications',
        this.buildEnableNotificationsBody(resourceIds),
      );
      const parsed = await this.parseSoapResponse(response);
      if (parsed?.enableRuntimeValueNotifications2 === undefined) {
        throw new Error('controller did not confirm the subscription');
      }
      this.resubscribePending = false;
      this.onSubscribed();
      this.logger.log(`Re-enabled notifications for ${resourceIds.length} resources`);
    } catch (error) {
      this.resubscribePending = true;
      this.logger.error(
        `Failed to re-enable notifications for ${resourceIds.length} resources, will retry before the next poll: ${errorMessage(error)}`,
      );
    }
  }

  /**
   * Send the login request and store the session cookie
   */
  private async login(): Promise<boolean> {
    if (!this.config) {
      throw new Error('IHC API not configured');
    }

    const body = this.buildSoapEnvelope(`
    <authenticate1 xmlns="${NAMESPACES.UTCS}" xmlns:i="${NAMESPACES.XSI}">
      <password>${this.escapeXml(this.config.password)}</password>
      <username>${this.escapeXml(this.config.username)}</username>
      <application>${DEFAULTS.APPLICATION_NAME}</application>
    </authenticate1>`);

    try {
      const response = await this.request(ENDPOINTS.AUTHENTICATION, 'authenticate', body);
      const parsed = await this.parseSoapResponse(response);
      this.authenticated = parsed?.authenticate2?.loginWasSuccessful === 'true';
      return this.authenticated;
    } catch (error) {
      this.authenticated = false;
      throw error;
    }
  }

  /**
   * Escape XML special characters
   */
  private escapeXml(str: string): string {
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');
  }

  /**
   * Get single resource value
   */
  async getResourceValue(resourceId: number): Promise<IhcValue | null> {
    const body = this.buildSoapEnvelope(`
    <getRuntimeValue1 xmlns="${NAMESPACES.UTCS}">
      <resourceID>${resourceId}</resourceID>
      <typeString />
    </getRuntimeValue1>`);

    try {
      const response = await this.authenticatedRequest(ENDPOINTS.RESOURCE_INTERACTION, 'getRuntimeValue', body);
      const parsed = await this.parseSoapResponse(response);
      return this.parseResourceValue(parsed?.getRuntimeValue2?.value);
    } catch {
      return null;
    }
  }

  /**
   * Get multiple resource values
   * Note: arrayItem elements go directly inside getRuntimeValues1, no wrapper element
   */
  async getResourceValues(resourceIds: number[]): Promise<Map<number, IhcValue>> {
    const results = new Map<number, IhcValue>();

    const resourceIdXml = resourceIds.map((id) => `<arrayItem>${id}</arrayItem>`).join('');
    const body = this.buildSoapEnvelope(`
    <getRuntimeValues1 xmlns="${NAMESPACES.UTCS}">${resourceIdXml}</getRuntimeValues1>`);

    try {
      const response = await this.authenticatedRequest(ENDPOINTS.RESOURCE_INTERACTION, 'getRuntimeValues', body);
      const parsed = await this.parseSoapResponse(response);
      const values = parsed?.getRuntimeValues2?.arrayItem;

      if (Array.isArray(values)) {
        for (const item of values) {
          const id = parseInt(item?.resourceID, 10);
          const value = this.parseResourceValue(item?.value);
          if (!isNaN(id) && value) {
            results.set(id, value);
          }
        }
      } else if (values) {
        const id = parseInt(values?.resourceID, 10);
        const value = this.parseResourceValue(values?.value);
        if (!isNaN(id) && value) {
          results.set(id, value);
        }
      }
    } catch {
      // Return empty map on error
    }

    return results;
  }

  /**
   * Parse resource value from XML response
   * Detects type based on which fields are present
   */
  private parseResourceValue(valueNode: any): IhcValue | null {
    if (!valueNode) return null;

    // Detect type based on field presence
    if (valueNode.integer !== undefined) {
      return { type: 'integer', value: parseInt(valueNode.integer, 10) };
    }

    if (valueNode.floatingPointValue !== undefined) {
      return { type: 'float', value: parseFloat(valueNode.floatingPointValue) };
    }

    if (valueNode.enumName !== undefined) {
      return {
        type: 'enum',
        definitionTypeID: parseInt(valueNode.definitionTypeID, 10),
        enumValueID: parseInt(valueNode.enumValueID, 10),
        enumName: valueNode.enumName,
      };
    }

    // Boolean values have a 'value' field
    if (valueNode.value !== undefined) {
      const val = valueNode.value;
      return { type: 'boolean', value: val === 'true' || val === true };
    }

    return null;
  }

  /**
   * Set resource value
   */
  async setResourceValue(resourceId: number, value: IhcValue): Promise<boolean> {
    const valueXml = this.buildValueXml(value);
    const body = this.buildSoapEnvelope(`
    <setResourceValue1 xmlns="${NAMESPACES.UTCS}" xmlns:i="${NAMESPACES.XSI}">
      ${valueXml}
      <typeString />
      <resourceID>${resourceId}</resourceID>
      <isValueRuntime>true</isValueRuntime>
    </setResourceValue1>`);

    try {
      const response = await this.authenticatedRequest(ENDPOINTS.RESOURCE_INTERACTION, 'setResourceValue', body);
      const parsed = await this.parseSoapResponse(response);
      return parsed?.setResourceValue2 === 'true';
    } catch {
      return false;
    }
  }

  /**
   * Replace the set of resources re-enabled after every (re)authentication
   */
  setNotificationResources(resourceIds: number[]): void {
    this.notificationResources = new Set(resourceIds);
  }

  /**
   * Build the enableRuntimeValueNotifications request
   * XML format based on Python IHC SDK (ihcsdk/ihcclient.py)
   */
  private buildEnableNotificationsBody(resourceIds: number[]): string {
    // Python SDK uses <a:arrayItem> elements directly inside the request (no wrapper)
    const resourceIdXml = resourceIds.map((id) => `<a:arrayItem>${id}</a:arrayItem>`).join('');
    return this.buildSoapEnvelope(`
    <enableRuntimeValueNotifications1 xmlns="${NAMESPACES.UTCS}"
        xmlns:a="http://www.w3.org/2001/XMLSchema"
        xmlns:i="http://www.w3.org/2001/XMLSchema-instance">
      ${resourceIdXml}
    </enableRuntimeValueNotifications1>`);
  }

  /**
   * Enable runtime value notifications for resources.
   * `resourceIds` is the complete set to keep subscribed: it is remembered
   * and re-enabled after every (re)authentication.
   */
  async enableNotifications(resourceIds: number[]): Promise<boolean> {
    this.setNotificationResources(resourceIds);
    const body = this.buildEnableNotificationsBody(resourceIds);

    try {
      const response = await this.authenticatedRequest(ENDPOINTS.RESOURCE_INTERACTION, 'enableRuntimeValueNotifications', body);
      const parsed = await this.parseSoapResponse(response);
      // Success if we have enableRuntimeValueNotifications2 element (presence indicates success)
      const hasResult = parsed?.enableRuntimeValueNotifications2 !== undefined;
      if (hasResult) {
        this.resubscribePending = false;
        this.onSubscribed();
      }
      return hasResult;
    } catch {
      return false;
    }
  }

  /**
   * Wait for resource value changes (long-polling).
   * Returns null on error (including an answer that is not a long-poll answer),
   * an empty array when nothing changed or the session was just re-authenticated.
   */
  async waitForChanges(timeoutSeconds: number = DEFAULTS.NOTIFICATION_TIMEOUT): Promise<ResourceChange[] | null> {
    // A re-subscribe after login failed: polling now would silently return nothing
    if (this.resubscribePending && this.notificationResources.size > 0) {
      const restored = await this.enableNotifications([...this.notificationResources]);
      if (!restored) {
        return null;
      }
    }

    const body = this.buildSoapEnvelope(`
    <waitForResourceValueChanges1 xmlns="${NAMESPACES.UTCS}">
      <waitTimeoutInSeconds>${timeoutSeconds}</waitTimeoutInSeconds>
    </waitForResourceValueChanges1>`);

    let response: string | null;
    try {
      // No retry after a re-authentication (like ihcsdk's _notify_fn): a retried
      // long-poll can take the new session's first changes for a loop that has
      // been superseded by a reconnect, and a superseded loop drops them.
      response = await this.authenticatedRequest(
        ENDPOINTS.RESOURCE_INTERACTION, 'waitForResourceValueChanges', body, { retry: false },
      );
    } catch {
      return null;
    }

    if (response === null) {
      // Re-authenticated after a long-poll that had worked: the current loop polls
      // again at once on the new, re-subscribed session. If the previous long-poll
      // also ended in a re-authentication, polling fails even on a fresh session:
      // report an error so the loop backs off instead of logging in again and again.
      if (this.longPollReauthenticated) {
        return null;
      }
      this.longPollReauthenticated = true;
      return [];
    }

    try {
      const parsed = await this.parseSoapResponse(response);
      const result = parsed?.waitForResourceValueChanges2;
      if (result === undefined) {
        // Not a long-poll answer (e.g. an empty body): an error, so the loop backs off
        return null;
      }
      this.longPollReauthenticated = false;

      const changes: ResourceChange[] = [];
      const items = result?.arrayItem;

      if (Array.isArray(items)) {
        for (const item of items) {
          // Skip invalid items (empty strings, whitespace-only, etc.)
          if (!item || typeof item === 'string') {
            continue;
          }
          const resourceId = parseInt(item?.resourceID, 10);
          const value = this.parseResourceValue(item?.value);
          if (!isNaN(resourceId) && value) {
            changes.push({ resourceId, value });
          }
        }
      } else if (items && typeof items === 'object' && items.resourceID !== undefined) {
        // Single item - must be an object with resourceID, not a string like "\n"
        const resourceId = parseInt(items?.resourceID, 10);
        const value = this.parseResourceValue(items?.value);
        if (!isNaN(resourceId) && value) {
          changes.push({ resourceId, value });
        }
      }
      // Note: items can be "\n", or the element empty, for timeout/empty response - this is handled by returning empty array

      return changes;
    } catch {
      return null;
    }
  }

  /**
   * Get system information
   * Note: Parameterless methods use empty body - method is identified by SOAPAction header
   */
  async getSystemInfo(): Promise<SystemInfo | null> {
    const body = this.buildSoapEnvelope('');

    try {
      const response = await this.authenticatedRequest(ENDPOINTS.CONFIGURATION, 'getSystemInfo', body);
      const parsed = await this.parseSoapResponse(response);
      const info = parsed?.getSystemInfo1;

      if (!info) return null;

      return {
        serialNumber: info.serialNumber || '',
        brand: info.brand || '',
        version: info.version || '',
        hwRevision: info.hwRevision || '',
        swDate: info.swDate || '',
        uptime: info.uptime || '',
      };
    } catch {
      return null;
    }
  }

  /**
   * Signal and battery of the wireless devices the controller has heard, by
   * serial number. Null when it does not answer (or has no wireless gateway).
   */
  async getAirlinkReadings(): Promise<Map<number, AirlinkReading> | null> {
    try {
      const response = await this.authenticatedRequest(ENDPOINTS.AIRLINK, 'getDetectedDeviceList', this.buildSoapEnvelope(''));
      const parsed = await this.parseSoapResponse(response);
      if (parsed?.getDetectedDeviceList1 === undefined) return null;

      const readings = new Map<number, AirlinkReading>();
      for (const item of [parsed.getDetectedDeviceList1?.arrayItem ?? []].flat()) {
        const serial = parseInt(item?.serialNumber, 10);
        const signal = parseInt(item?.signalStrength, 10);
        if (item?.detected === 'true' && !isNaN(serial) && !isNaN(signal)) {
          readings.set(serial, { signal, lowBattery: item.batteryLevel === '0' });
        }
      }
      return readings;
    } catch {
      return null;
    }
  }

  /**
   * Test connection to controller
   */
  async testConnection(): Promise<boolean> {
    try {
      const info = await this.getSystemInfo();
      return info !== null;
    } catch {
      return false;
    }
  }

  /**
   * Get project info (version, revision, etc.)
   */
  async getProjectInfo(): Promise<{ projectMajorRevision: number; projectMinorRevision: number } | null> {
    const body = this.buildSoapEnvelope('');

    try {
      const response = await this.authenticatedRequest(ENDPOINTS.CONTROLLER, 'getProjectInfo', body);
      const parsed = await this.parseSoapResponse(response);
      const info = parsed?.getProjectInfo1;

      if (!info) return null;

      return {
        projectMajorRevision: parseInt(info.projectMajorRevision, 10) || 0,
        projectMinorRevision: parseInt(info.projectMinorRevision, 10) || 0,
      };
    } catch {
      return null;
    }
  }

  /**
   * Get number of project segments
   */
  async getProjectNumberOfSegments(): Promise<number> {
    const body = this.buildSoapEnvelope('');

    try {
      const response = await this.authenticatedRequest(ENDPOINTS.CONTROLLER, 'getIHCProjectNumberOfSegments', body);
      const parsed = await this.parseSoapResponse(response);
      return parseInt(parsed?.getIHCProjectNumberOfSegments1, 10) || 0;
    } catch {
      return 0;
    }
  }

  /**
   * Get a single project segment (base64 encoded, compressed)
   */
  async getProjectSegment(segment: number, majorRevision: number, minorRevision: number): Promise<string | null> {
    const body = this.buildSoapEnvelope(`
    <getIHCProjectSegment1 xmlns="${NAMESPACES.UTCS}">${segment}</getIHCProjectSegment1>
    <getIHCProjectSegment2 xmlns="${NAMESPACES.UTCS}">${majorRevision}</getIHCProjectSegment2>
    <getIHCProjectSegment3 xmlns="${NAMESPACES.UTCS}">${minorRevision}</getIHCProjectSegment3>`);

    try {
      const response = await this.authenticatedRequest(ENDPOINTS.CONTROLLER, 'getIHCProjectSegment', body);
      const parsed = await this.parseSoapResponse(response);
      return parsed?.getIHCProjectSegment4?.data || null;
    } catch {
      return null;
    }
  }

  /**
   * Get complete project in a single request (base64 encoded, compressed)
   */
  async getProject(): Promise<string | null> {
    const body = this.buildSoapEnvelope('');

    try {
      const response = await this.authenticatedRequest(ENDPOINTS.CONTROLLER, 'getIHCProject', body);
      const parsed = await this.parseSoapResponse(response);
      return parsed?.getIHCProject1?.data || null;
    } catch {
      return null;
    }
  }

  /**
   * Get controller state
   */
  async getState(): Promise<string | null> {
    const body = this.buildSoapEnvelope('');

    try {
      const response = await this.authenticatedRequest(ENDPOINTS.CONTROLLER, 'getState', body);
      const parsed = await this.parseSoapResponse(response);
      return parsed?.getState1 || null;
    } catch {
      return null;
    }
  }

  /**
   * Validate that a resource ID exists on the controller
   * Returns true if the resource exists and can be read
   */
  async validateResourceId(resourceId: number): Promise<boolean> {
    if (!resourceId || resourceId <= 0) {
      return false;
    }

    try {
      const value = await this.getResourceValue(resourceId);
      return value !== null;
    } catch {
      return false;
    }
  }

  /**
   * Get user log from controller
   * Contains system messages including battery warnings
   */
  async getUserLog(language: string = 'da'): Promise<string | null> {
    const body = this.buildSoapEnvelope(`
    <getUserLog1 xmlns="${NAMESPACES.UTCS}" />
    <getUserLog2 xmlns="${NAMESPACES.UTCS}">0</getUserLog2>
    <getUserLog3 xmlns="${NAMESPACES.UTCS}">${language}</getUserLog3>`);

    try {
      const response = await this.authenticatedRequest(ENDPOINTS.CONFIGURATION, 'getUserLog', body);
      const parsed = await this.parseSoapResponse(response);
      if (parsed?.getUserLog4 === undefined) return null;
      const base64Data = parsed.getUserLog4?.data;
      if (typeof base64Data !== 'string') return ''; // An empty log

      // Decode base64 to UTF-8 string
      return Buffer.from(base64Data, 'base64').toString('utf-8');
    } catch {
      return null;
    }
  }

  /**
   * Clear the user log on the controller
   * This removes old battery warnings so they don't re-trigger after battery replacement
   */
  async clearUserLog(): Promise<boolean> {
    const body = this.buildSoapEnvelope(`
    <clearUserLog1 xmlns="${NAMESPACES.UTCS}" />`);

    try {
      await this.authenticatedRequest(ENDPOINTS.CONFIGURATION, 'clearUserLog', body);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Parse user log for battery low warnings
   * Only considers warnings from the last 48 hours so that replaced batteries
   * are automatically cleared when the controller stops logging new warnings.
   * Log format: 2026.01.15 09:18:00\tAdvarsel\tSensoren "Name" melder lavt batteriniveau.
   */
  parseBatteryWarnings(logText: string): string[] {
    const lowBatterySensors: string[] = [];
    const cutoff = Date.now() - 48 * 60 * 60 * 1000; // 48 hours ago

    // Match timestamp + battery warning on the same line
    const pattern = /(\d{4}\.\d{2}\.\d{2}\s+\d{2}:\d{2}:\d{2})\t\S+\tSensoren\s+"([^"]+)"\s+melder\s+lavt\s+batteriniveau/gi;

    let match;
    while ((match = pattern.exec(logText)) !== null) {
      const timestamp = match[1]; // e.g. "2026.01.15 09:18:00"
      const sensorName = match[2];

      // Parse timestamp: "2026.01.15 09:18:00" -> Date
      const entryTime = new Date(timestamp.replace(/\./g, '-')).getTime();
      if (entryTime < cutoff) continue;

      if (!lowBatterySensors.includes(sensorName)) {
        lowBatterySensors.push(sensorName);
      }
    }

    return lowBatterySensors;
  }
}
