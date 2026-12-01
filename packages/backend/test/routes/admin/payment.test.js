/**
 * Test: POST /admin/payment loads the consumer's payment provider
 * (`payment-providers/<productId>.js` under the instance's cwd) as an ES module
 * whose default export is a class
 *
 * Run: npx omega test backend:routes/admin/payment
 *
 * Each case sends one real request through the `omega_api` dispatch, signed in
 * as the admin persona, with the instance's cwd at a scratch folder holding the
 * provider file.
 */
const fs = require('node:fs');
const path = require('node:path');
const { bootOmega } = require('../../helpers/_boot-omega.js');
const { captureOutput } = require('../../helpers/_capture-output.js');
const { scratch, dispatchPost } = require('../../helpers/_handler-cases.js');
const defineCases = require('../../../dist/vendor/devkit/test/define-cases.js');

const PRODUCT_ID = 'scratch-product';
const BODY = { payload: { details: { productIdGlobal: PRODUCT_ID } } };

// A provider that answers what it was built with and handed
const ESM_PROVIDER = `export default class ScratchProvider {
  async process(data) {
    return { productId: data.payload.details.productIdGlobal, hasOmega: typeof this.omega.cwd === 'string' };
  }
}
`;

// The old form: its process() would leave a marker beside the file
const COMMONJS_PROVIDER = `const fs = require('node:fs');
const path = require('node:path');

module.exports = class ScratchProvider {
  async process() {
    fs.writeFileSync(path.join(__dirname, 'processed'), 'yes');
    return { ran: true };
  }
};
`;

module.exports = defineCases({
  description: 'Admin payment route: the consumer payment provider is an ES module class',
  type: 'group',

  tests: [
    {
      name: 'an-es-module-provider-class-is-built-and-processes-the-payload',
      async run({ expect, after, accounts }) {
        const omega = bootOmega();
        omega.cwd = scratch(after, { [`payment-providers/${PRODUCT_ID}.js`]: ESM_PROVIDER });

        const answer = await dispatchPost(omega, '/omega/admin/payment', BODY, { Authorization: `Bearer ${accounts.admin.privateKey}` });

        expect(answer.status, answer.text).toBe(200);
        expect(JSON.parse(answer.text), 'the route answers what process() returned').toEqual({ productId: PRODUCT_ID, hasOmega: true });
      },
    },

    {
      name: 'a-module-exports-provider-is-refused-by-name-and-answered-as-a-provider-that-failed-to-load',
      async run({ expect, after, accounts }) {
        const omega = bootOmega();
        omega.cwd = scratch(after, { [`payment-providers/${PRODUCT_ID}.js`]: COMMONJS_PROVIDER });
        const file = path.join(omega.cwd, 'payment-providers', `${PRODUCT_ID}.js`);

        let answer = null;
        const output = await captureOutput(async () => {
          answer = await dispatchPost(omega, '/omega/admin/payment', BODY, { Authorization: `Bearer ${accounts.admin.privateKey}` });
        });

        expect(answer.status, answer.text).toBe(200);
        expect(JSON.parse(answer.text), 'the empty answer a provider that failed to load gets').toEqual({});
        expect(fs.existsSync(path.join(omega.cwd, 'payment-providers', 'processed')), 'process() never ran').toBe(false);
        expect(output.stdout + output.stderr, 'the log names the file and the form it must take').toContain(`${file} must be an ES module with one default export (`);
      },
    },
  ],
});
