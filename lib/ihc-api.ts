'use strict';

import * as http from 'http';
import * as https from 'https';
import { parseStringPromise } from 'xml2js';
import {
  ENDPOINTS, NAMESPACES, DEFAULTS, RETRY_STATUS_CODES,
} from './constants';
import type {
  IhcConfig, IhcValue, ResourceChange, SystemInfo,
} from './ihc-types';

/**
 * IHC Controller SOAP API Client
 */
export class IhcApi {
  private config: IhcConfig | null = null;
  private cookies: string[] = [];
  private authenticated = false;
  private reauthenticating = false;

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
        return `<value xsi:type="a:WSEnumValue" xmlns:a="${ns}"><a:definitionTypeID>${value.definitionTypeID}</a:definitionTypeID><a:enumValueID>${value.enumValueID}</a:enumValueID><a:enumName>${value.enumName}</a:enumName></value>`;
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
    const isHttps = url.protocol === 'https:';
    const client = isHttps ? https : http;

    const options: http.RequestOptions = {
      hostname: url.hostname,
      port: url.port || (isHttps ? 443 : 80),
      path: endpoint,
      method: 'POST',
      headers: {
        Host: url.host,
        'Content-Type': 'text/xml; charset=UTF-8',
        'Content-Length': Buffer.byteLength(body),
        'Cache-Control': 'no-cache',
        SOAPAction: action,
        ...(this.cookies.length > 0 && { Cookie: this.cookies.join('; ') }),
      },
      timeout: DEFAULTS.REQUEST_TIMEOUT,
    };

    return new Promise((resolve, reject) => {
      const req = client.request(options, (res) => {
        // Store cookies from response
        const setCookies = res.headers['set-cookie'];
        if (setCookies) {
          this.cookies = setCookies.map((c) => c.split(';')[0]);
        }

        // Check for retry-able status codes
        if (res.statusCode && RETRY_STATUS_CODES.includes(res.statusCode) && retries > 0) {
          setTimeout(() => {
            this.request(endpoint, action, body, retries - 1).then(resolve).catch(reject);
          }, DEFAULTS.RETRY_DELAY);
          return;
        }

        if (res.statusCode !== 200) {
          reject(new Error(`HTTP ${res.statusCode}: ${res.statusMessage}`));
          return;
        }

        let data = '';
        res.on('data', (chunk) => {
          data += chunk;
        });
        res.on('end', () => resolve(data));
      });

      req.on('error', reject);
      req.on('timeout', () => {
        req.destroy();
        reject(new Error('Request timeout'));
      });

      req.write(body);
      req.end();
    });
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
           || lowerXml.includes('fault')
           || lowerXml.includes('invalid session');
  }

  /**
   * Make authenticated request with auto re-authentication on session expiry
   */
  private async authenticatedRequest(endpoint: string, action: string, body: string): Promise<string> {
    try {
      const response = await this.request(endpoint, action, body);

      // Check if session expired
      if (this.isSessionExpired(response) && !this.reauthenticating) {
        this.authenticated = false;
        this.reauthenticating = true;
        try {
          const reauthed = await this.authenticate();
          if (reauthed) {
            // Retry the original request
            return this.request(endpoint, action, body);
          } else {
            throw new Error('Re-authentication failed');
          }
        } finally {
          this.reauthenticating = false;
        }
      }

      return response;
    } catch (error) {
      // Mark as not authenticated on errors
      this.authenticated = false;

      // On HTTP error, try re-authenticating
      if (!this.reauthenticating && this.config) {
        this.reauthenticating = true;
        try {
          const reauthed = await this.authenticate();
          if (reauthed) {
            return this.request(endpoint, action, body);
          }
        } finally {
          this.reauthenticating = false;
        }
      }
      throw error;
    }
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
   * Authenticate with IHC controller
   */
  async authenticate(): Promise<boolean> {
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
   * Pulse a boolean resource (set true, wait, set false)
   */
  async pulseResource(resourceId: number, durationMs = 100): Promise<boolean> {
    const success = await this.setResourceValue(resourceId, { type: 'boolean', value: true });
    if (!success) return false;

    await new Promise((resolve) => setTimeout(resolve, durationMs));
    return this.setResourceValue(resourceId, { type: 'boolean', value: false });
  }

  /**
   * Enable runtime value notifications for resources
   * XML format based on Python IHC SDK (ihcsdk/ihcclient.py)
   */
  async enableNotifications(resourceIds: number[]): Promise<boolean> {
    // Python SDK uses <a:arrayItem> elements directly inside the request (no wrapper)
    const resourceIdXml = resourceIds.map((id) => `<a:arrayItem>${id}</a:arrayItem>`).join('');
    const body = this.buildSoapEnvelope(`
    <enableRuntimeValueNotifications1 xmlns="${NAMESPACES.UTCS}"
        xmlns:a="http://www.w3.org/2001/XMLSchema"
        xmlns:i="http://www.w3.org/2001/XMLSchema-instance">
      ${resourceIdXml}
    </enableRuntimeValueNotifications1>`);

    try {
      const response = await this.authenticatedRequest(ENDPOINTS.RESOURCE_INTERACTION, 'enableRuntimeValueNotifications', body);
      const parsed = await this.parseSoapResponse(response);
      // Success if we have enableRuntimeValueNotifications2 element (presence indicates success)
      const hasResult = parsed?.enableRuntimeValueNotifications2 !== undefined;
      return hasResult;
    } catch {
      return false;
    }
  }

  /**
   * Wait for resource value changes (long-polling)
   */
  async waitForChanges(timeoutSeconds: number = DEFAULTS.NOTIFICATION_TIMEOUT): Promise<ResourceChange[] | null> {
    const body = this.buildSoapEnvelope(`
    <waitForResourceValueChanges1 xmlns="${NAMESPACES.UTCS}">
      <waitTimeoutInSeconds>${timeoutSeconds}</waitTimeoutInSeconds>
    </waitForResourceValueChanges1>`);

    try {
      const response = await this.authenticatedRequest(ENDPOINTS.RESOURCE_INTERACTION, 'waitForResourceValueChanges', body);
      const parsed = await this.parseSoapResponse(response);
      const changes: ResourceChange[] = [];

      const items = parsed?.waitForResourceValueChanges2?.arrayItem;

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
      // Note: items can be "\n" for timeout/empty response - this is handled by returning empty array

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
      const base64Data = parsed?.getUserLog4?.data;

      if (!base64Data) return null;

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
