/**
 * `omega.push`: notifications to the brand's phone apps, straight at Apple. The call, the
 * signing and the connection are devkit's apns.js, the same a desktop app sends with; here is
 * what a backend adds: its apps, and its keys out of its own env. Browsers are notification.js.
 * One per instance, so every request signs with the one signature this process keeps: Apple
 * refuses new ones that come too often. The contract: docs/backend/architecture.md.
 */
const { appsSentFrom } = require('@omega.js/config');
const { createPushSender } = require('@omega.js/devkit/apns');
const { PUSH_KEY_NAMES, unpackPushKey } = require('@omega.js/devkit/push-keys');
const { isCapturing } = require('./capture-gate.js');

/**
 * The push surface of one instance.
 * @param {object} omega - The Omega instance.
 * @returns {{ send: function }} `send(messages, options)`, devkit's createPushSender.
 */
function createPush(omega) {
  return createPushSender({
    apps: () => appsSentFrom(omega.config, 'backend'),
    keyOf: (environment) => {
      const name = PUSH_KEY_NAMES[environment].key;
      if (!omega.env.has(name)) return { missing: `no ${environment} push key in this backend (${name})` };

      return unpackPushKey(omega.env.get(name)) || { missing: `the ${environment} push key in this backend is not readable (${name})` };
    },
    isCapturing: () => isCapturing(omega.logger),
  });
}

module.exports = { createPush };
