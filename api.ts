'use strict';

import Homey from 'homey/lib/Homey';
import { IhcApi } from './lib/ihc-api';

interface ApiRequest {
  homey: Homey;
  body?: any;
  query?: any;
  params?: any;
}

module.exports = {
  /**
   * Test connection to IHC controller
   */
  async testConnection({ homey, body }: ApiRequest) {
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
    } catch (error: any) {
      return { success: false, error: error.message || 'Connection failed' };
    }
  },
};
