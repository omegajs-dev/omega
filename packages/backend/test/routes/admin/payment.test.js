/**
 * Test: POST /admin/payment loads the consumer's payment provider
 * (`payment-providers/<productId>.js` under the instance's cwd) as an ES module
 * whose default export is a class, and only for a product id the provider
 * name rule allows (lowercase letters, digits and hyphens)
 *
 * Each case sends one real request through the `omega_api` dispatch, signed in
 * as the admin persona, with the instance's cwd at a scratch folder holding the
 * provider file.
 */
const fs = require('node:fs');
const path = require('node:path');
const { dispatch } = require('../../../dist/omega/router.js');
const { bootOmega } = require('../../helpers/_boot-omega.js');
const { serveOnce } = require('../../helpers/_handler-cases.js');
const assert = require('node:assert/strict');
const { describe, test, emulator, writeTree, captureWrites } = require('@omega.js/backend/test');

const PRODUCT_ID = 'scratch-product-2';
const BODY = { payload: { details: { productIdGlobal: PRODUCT_ID } } };

// A provider that answers what it was built with and handed
const ESM_PROVIDER = `export default class ScratchProvider {
  async process(data) {
    return { productId: data.payload.details.productIdGlobal, hasOmega: typeof this.omega.cwd === 'string' };
  }
}
`;

// The CommonJS form, which is refused: its process() would leave a marker beside the file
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

describe('Admin payment route: the consumer payment provider is an ES module class', () => {
  test('an-es-module-provider-class-is-built-and-processes-the-payload', async () => {
    const { accounts } = await emulator();
    const omega = bootOmega();
    omega.cwd = writeTree({ [`payment-providers/${PRODUCT_ID}.js`]: ESM_PROVIDER }, 'omega-backend-handlers-');

    const answer = await pay(omega, accounts.admin, BODY);

    assert.strictEqual(answer.status, 200, answer.text);
    assert.deepStrictEqual(JSON.parse(answer.text), { productId: PRODUCT_ID, hasOmega: true }, 'the route answers what process() returned');
  });

  test('a-module-exports-provider-is-refused-by-name-and-answered-as-a-provider-that-failed-to-load', async (t) => {
    const { accounts } = await emulator();
    const omega = bootOmega();
    omega.cwd = writeTree({ [`payment-providers/${PRODUCT_ID}.js`]: COMMONJS_PROVIDER }, 'omega-backend-handlers-');
    const file = path.join(omega.cwd, 'payment-providers', `${PRODUCT_ID}.js`);

    const writes = captureWrites(t);
    const answer = await pay(omega, accounts.admin, BODY);
    writes.stop();

    assert.strictEqual(answer.status, 200, answer.text);
    assert.deepStrictEqual(JSON.parse(answer.text), {}, 'the empty answer a provider that failed to load gets');
    assert.strictEqual(fs.existsSync(path.join(omega.cwd, 'payment-providers', 'processed')), false, 'process() never ran');
    assert.ok([...writes.stdout, ...writes.stderr].join('').includes(`${file} must be an ES module with one default export (`), 'the log names the file and the form it must take');
  });

  test('a-product-id-outside-the-provider-name-rule-answers-400-and-the-file-it-would-reach-is-never-loaded', async () => {
    const { accounts } = await emulator();
    const omega = bootOmega();
    omega.cwd = writeTree(Object.fromEntries(REFUSED.map(({ reaches }) => [reaches, RECORDING_PROVIDER])), 'omega-backend-handlers-');

    for (const { id, reaches } of REFUSED) {
      const answer = await pay(omega, accounts.admin, { payload: { details: { productIdGlobal: id } } });

      assert.strictEqual(answer.status, 400, `${id}: ${answer.text}`);
      assert.strictEqual(fs.existsSync(`${path.join(omega.cwd, reaches)}.loaded`), false, `${id}: ${reaches} was never loaded`);
    }
  });

  test('no-product-id-answers-400-no-product-id', async () => {
    const { accounts } = await emulator();
    const answer = await pay(bootOmega(), accounts.admin, { payload: { details: {} } });

    assert.strictEqual(answer.status, 400, answer.text);
    assert.ok(answer.text.includes('No productId'));
  });
});
