/**
 * The loadModule stubs for client modules that more than one suite stands in
 * for. Each is a `stubs` map, the import path to the source it answers: pass it
 * as is, or spread it beside a suite's own.
 */

const FORM_MANAGER = '@omega.js/client/modules/form-manager.js';

/**
 * FormManager as a bare class, for a section that only constructs it. The
 * published build's `module.exports =` tail clobbers the harness bundle's own
 * exports, so the real one never stands in.
 */
const FORM_MANAGER_STUB = { [FORM_MANAGER]: 'export class FormManager {}' };

/** FormManager forwarding each construction to `globalThis.__makeFormManager`: the real one wants a live DOM. */
const FORM_MANAGER_SEAM_STUB = {
  [FORM_MANAGER]: 'export const FormManager = function (...args) { return globalThis.__makeFormManager(...args); };',
};

/** The analytics module the facade configures, inert: the seams it sets are not what a suite drives. */
const ANALYTICS_STUB = {
  '@omega.js/client/modules/analytics.js': `export const analytics = {
    configure() {},
    event() {},
    transports: { browser: {} },
    createConsentGate: () => ({ granted: () => false }),
    identity: {},
  };`,
};

/** The motion module without its price tween: nothing a suite renders shows a price. */
const MOTION_STUB = {
  '@omega.js/client/modules/motion.js': 'export function parseCountTarget() { return null; } export function formatCount() { return \'\'; }',
};

module.exports = { FORM_MANAGER_STUB, FORM_MANAGER_SEAM_STUB, ANALYTICS_STUB, MOTION_STUB };
