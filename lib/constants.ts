'use strict';

/**
 * IHC Controller SOAP endpoints
 */
export const ENDPOINTS = {
  AUTHENTICATION: '/ws/AuthenticationService',
  CONTROLLER: '/ws/ControllerService',
  RESOURCE_INTERACTION: '/ws/ResourceInteractionService',
  CONFIGURATION: '/ws/ConfigurationService',
  AIRLINK: '/ws/AirlinkManagementService',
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
  POLLING_INTERVAL: 30000, // 30 seconds while notifications do not work, or a poll is due
  POLLING_INTERVAL_NOTIFIED: 5 * 60 * 1000, // 5 minutes while they do, in case a change is lost
  STATUS_CHECK_INTERVAL: 60 * 60 * 1000, // battery and signal, every hour
  STATUS_CHECK_DELAY: 5000, // after a device registers, so that devices starting together share one check
  SETTINGS_DELAY: 1000, // the settings page saves address, username and password one by one
  TURN_ON_TIME: 100, // between turning a dimmer on and setting its level: it can miss a level sent at once
  LEVEL_REPORT_TIMEOUT: 2000, // for the chosen level to be reported after a light is turned on for it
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
