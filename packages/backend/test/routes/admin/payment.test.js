/**
 * Test: POST /admin/payment loads the consumer's payment provider
 * (`payment-providers/<productId>.js` under the instance's cwd) as an ES module
 * whose default export is a class, and only for a product id the provider
 * name rule allows (lowercase letters, digits and hyphens)
 *
 * Run: npx omega test backend:routes/admin/payment
 *
 * Each case sends one real request through the `omega_api` dispatch, signed in
 * as the admin persona, with the instance's cwd at a scratch folder holding the
 * provider file.
 */
const fs = require('node:fs');
const path = require('node:path');
const { dispatch } = require('../../../dist/omega/router.js');
const { bootOmega } = require('../../helpers/_boot-omega.js');
const { captureOutput } = require('../../helpers/_capture-output.js');
const { scratch, serveOnce } = require('../../helpers/_handler-cases.js');
const { withScratchHome } = require('../../helpers/_scratch-home.js');
const defineCases = require('../../../dist/vendor/devkit/test/define-cases.js');

const PRODUCT_ID = 'scratch-product-2';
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

// A provider that leaves `<its own path>.loaded` the moment it is loaded
const RECORDING_PROVIDER = `import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

fs.writeFileSync(\`\${fileURLToPath(import.meta.url)}.loaded\`, 'yes');

export default class ReachedProvider {
  async process() {
    return { reached: true };
  }
}
`;

// Each refused id, and the file under the cwd it would have reached
const REFUSED = [
  { id: '../escape', reaches: 'escape.js' },
  { id: 'nested/escape', reaches: 'payment-providers/nested/escape.js' },
  { id: 'escape.v2', reaches: 'payment-providers/escape.v2.js' },
  { id: 'Escape', reaches: 'payment-providers/Escape.js' },
  { id: 'escape_one', reaches: 'payment-providers/escape_one.js' },
];

// One admin POST to the route through dispatch()
const pay = (omega, admin, body) => serveOnce((req, res) => dispatch(omega, req, res), {
  path: '/omega/admin/payment',
  method: 'POST',
  headers: { Authorization: `Bearer ${admin.privateKey}` },
  body,
});

module.exports = defineCases(withScratchHome({
  description: 'Admin payment route: the consumer payment provider is an ES module class',
  type: 'group',

  tests: [
    {
      name: 'an-es-module-provider-class-is-built-and-processes-the-payload',
      async run({ expect, after, accounts }) {
        const omega = bootOmega();
        omega.cwd = scratch(after, { [`payment-providers/${PRODUCT_ID}.js`]: ESM_PROVIDER });

        const answer = await pay(omega, accounts.admin, BODY);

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
          answer = await pay(omega, accounts.admin, BODY);
        });

        expect(answer.status, answer.text).toBe(200);
        expect(JSON.parse(answer.text), 'the empty answer a provider that failed to load gets').toEqual({});
        expect(fs.existsSync(path.join(omega.cwd, 'payment-providers', 'processed')), 'process() never ran').toBe(false);
        expect(output.stdout + output.stderr, 'the log names the file and the form it must take').toContain(`${file} must be an ES module with one default export (`);
      },
    },

    {
      name: 'a-product-id-outside-the-provider-name-rule-answers-400-and-the-file-it-would-reach-is-never-loaded',
      async run({ expect, after, accounts }) {
        const omega = bootOmega();
        omega.cwd = scratch(after, Object.fromEntries(REFUSED.map(({ reaches }) => [reaches, RECORDING_PROVIDER])));

        for (const { id, reaches } of REFUSED) {
          const answer = await pay(omega, accounts.admin, { payload: { details: { productIdGlobal: id } } });

          expect(answer.status, `${id}: ${answer.text}`).toBe(400);
          expect(fs.existsSync(`${path.join(omega.cwd, reaches)}.loaded`), `${id}: ${reaches} was never loaded`).toBe(false);
        }
      },
    },

    {
      name: 'no-product-id-answers-400-no-product-id',
      async run({ expect, accounts }) {
        const answer = await pay(bootOmega(), accounts.admin, { payload: { details: {} } });

        expect(answer.status, answer.text).toBe(400);
        expect(answer.text).toContain('No productId');
      },
    },
  ],
}));
