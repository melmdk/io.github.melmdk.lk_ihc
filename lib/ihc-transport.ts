'use strict';

import * as http from 'http';
import * as https from 'https';

/**
 * One HTTP POST to the IHC controller.
 */
export interface IhcTransportRequest {
  /** Controller base URL from the app settings, e.g. `http://192.168.1.10`. */
  url: string;
  /** Service path, e.g. `/ws/ResourceInteractionService`. */
  path: string;
  headers: Record<string, string | number>;
  body: string;
  timeoutMs: number;
}

/**
 * The raw HTTP answer. Status handling, retries and cookies stay in IhcApi.
 */
export interface IhcTransportResponse {
  statusCode: number;
  statusMessage: string;
  /** Raw `Set-Cookie` header values, empty when the answer sets none. */
  setCookies: string[];
  body: string;
}

/**
 * Sends one request to the controller. Rejects on network errors and timeouts.
 * Kept separate from IhcApi so tests can substitute an in-memory controller.
 */
export type IhcTransport = (request: IhcTransportRequest) => Promise<IhcTransportResponse>;

/**
 * Default transport: plain http/https against the controller.
 */
export const httpTransport: IhcTransport = (request) => new Promise((resolve, reject) => {
  const url = new URL(request.url);
  const isHttps = url.protocol === 'https:';
  const client = isHttps ? https : http;

  const req = client.request({
    hostname: url.hostname,
    port: url.port || (isHttps ? 443 : 80),
    path: request.path,
    method: 'POST',
    headers: request.headers,
    timeout: request.timeoutMs,
  }, (res) => {
    const chunks: Buffer[] = [];
    res.on('data', (chunk: Buffer) => chunks.push(chunk));
    res.on('end', () => resolve({
      statusCode: res.statusCode ?? 0,
      statusMessage: res.statusMessage ?? '',
      setCookies: res.headers['set-cookie'] ?? [],
      body: Buffer.concat(chunks).toString('utf8'),
    }));
    res.on('error', reject);
  });

  req.on('error', reject);
  req.on('timeout', () => {
    req.destroy();
    reject(new Error('Request timeout'));
  });

  req.write(request.body);
  req.end();
});
