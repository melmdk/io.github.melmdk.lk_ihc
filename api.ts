'use strict';

import Homey from 'homey/lib/Homey';
import { IhcApi } from './lib/ihc-api';

interface ApiRequest {
  homey?: Homey;
  body?: { url?: string; username?: string; password?: string };
  query?: unknown;
  params?: unknown;
}

module.exports = {
  /**
   * Test connection to IHC controller
   */
  async testConnection({ body }: ApiRequest) {
    const { url, username, password } = body || {};

    if (!url || !username) {
      return { success: false, error: 'Missing URL or username' };
    }

    const api = new IhcApi();
    api.configure({ url, username, password: password || '' });

    try {
      const authenticated = await api.authenticate();

      if (!authenticated) {
        return { success: false, error: 'Authentication failed - check credentials' };
      }

      const info = await api.getSystemInfo();
      return { success: true, info };
    } catch (error) {
      return { success: false, error: (error as Error).message || 'Connection failed' };
    }
  },
};
