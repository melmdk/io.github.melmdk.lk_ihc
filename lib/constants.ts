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
  RETRY_ATTEMPTS: 3,
  RETRY_DELAY: 200, // 200ms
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
