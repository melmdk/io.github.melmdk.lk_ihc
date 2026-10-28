'use strict';

/**
 * IHC Controller SOAP endpoints
 */
export const ENDPOINTS = {
  AUTHENTICATION: '/ws/AuthenticationService',
  CONTROLLER: '/ws/ControllerService',
  RESOURCE_INTERACTION: '/ws/ResourceInteractionService',
  CONFIGURATION: '/ws/ConfigurationService',
} as const;

/**
 * SOAP namespaces
 */
export const NAMESPACES = {
  SOAP_ENV: 'http://schemas.xmlsoap.org/soap/envelope/',
  UTCS: 'utcs',
  UTCS_VALUES: 'utcs.values',
  XSI: 'http://www.w3.org/2001/XMLSchema-instance',
  XSD: 'http://www.w3.org/2001/XMLSchema',
} as const;

/**
 * Default configuration values
 */
export const DEFAULTS = {
  POLLING_INTERVAL: 30000, // 30 seconds fallback (primary detection via notifications)
  REQUEST_TIMEOUT: 30000, // 30 seconds
  NOTIFICATION_TIMEOUT: 10, // 10 seconds for long-polling (matches Python SDK)
  NOTIFICATION_MAX_ERRORS: 5, // failed long-polls in a row before reconnecting
  NOTIFICATION_BACKOFF_INITIAL: 2000, // 2 s after the first failed long-poll, doubling
  NOTIFICATION_BACKOFF_MAX: 10000, // capped at 10 s
  RETRY_ATTEMPTS: 3,
  RETRY_DELAY: 200, // 200ms
  SETTINGS_READY_TIMEOUT: 10000, // longest a settings save waits for a login before skipping the resource ID check
  APPLICATION_NAME: 'treeview',
} as const;

/**
 * Controller states
 */
export const CONTROLLER_STATES = {
  READY: 'text.ctrl.state.ready',
} as const;

/**
 * HTTP status codes that trigger retry
 */
export const RETRY_STATUS_CODES = [502, 503, 504];
