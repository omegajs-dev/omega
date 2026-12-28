// Notifications to the brand's phone apps, straight at Apple: `omega.push`. The call, the signing
// and the connection are devkit's apns.js, the same a backend sends with. An app holds no push
// key, since anyone can unpack one: it reads the copy `omega manage` wrote on the owner's own
// computer, so on any other computer every message is answered with why there is no key.
// docs/desktop/push.md.

const { companyBrandId } = require('@omega.js/config');
const { createPushSender } = require('@omega.js/devkit/apns');
const { computerPushKeys } = require('@omega.js/devkit/push-keys');

const push = {
  _initialized: false,
  _omega:       null,

  initialize(omega) {
    push._initialized = true;
    push._omega = omega;
  },

  /**
   * Send one message, or a list.
   * @param {object|object[]} messages - devkit's createPushSender says what one holds.
   * @param {object} [options] - `{ timeoutMs, origins }`, the same.
   * @returns {Promise<Array<{ ok: boolean, refused: 'device'|'key'|null, reason: string|null, captured?: boolean }>>}
   */
  async send(messages, options) {
    const { config } = push._omega;
    const computer = computerPushKeys(companyBrandId({ brand: config.brand, company: config.company }));
    const keys = computer.read();

    return createPushSender({
      apps: () => config.certificates?.providers?.apple?.apps || [],
      keyOf: (environment) => keys[environment] || { missing: `no ${environment} push key on this computer (${computer.file})` },
      isCapturing: () => push._omega.isTesting() && !process.env.TEST_EXTENDED_MODE,
      signed: computer.signed,
    }).send(messages, options);
  },
};

module.exports = push;
