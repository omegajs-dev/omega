/**
 * The client's runtime log tag, `[@omega.js/client:<module>]`: this package's
 * binding of @omega.js/config's one runtime logger factory. Every client
 * module logs through it; no module hand-writes a tag.
 *
 * It passes the factory on for @omega.js/web's core js, which ships as source
 * and has no @omega.js/config of its own to import from.
 */
import { runtimeLogger } from '@omega.js/config/runtime-logger';

export { runtimeLogger };

export const createLogger = runtimeLogger('@omega.js/client');

export default createLogger;
