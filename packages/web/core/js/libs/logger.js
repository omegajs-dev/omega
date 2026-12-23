/**
 * The web runtime's log tag, `[@omega.js/web:<module>]`: web's binding of the
 * one runtime logger factory (docs/shared/logging.md).
 *
 * Web's OWN file on purpose: @omega.js/client's `createLogger` stamps the
 * client's package segment. The factory comes through the client because core js
 * ships as source, and a published install has no @omega.js/config.
 */
import { runtimeLogger } from '@omega.js/client/modules/logger.js';

export const createLogger = runtimeLogger('@omega.js/web');

export default createLogger;
