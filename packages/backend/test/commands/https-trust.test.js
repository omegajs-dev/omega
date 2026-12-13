/**
 * Test: the children of `omega emulator` and `omega serve` TRUST the local
 * certificate: internal calls loop back through the mkcert TLS proxy, so the
 * child gets the mkcert root through `NODE_EXTRA_CA_CERTS` (devkit's
 * `mkcertCaRootPem`), the variable an `omega dev` leg gets, and VERIFIES rather
 * than skipping with `NODE_TLS_REJECT_UNAUTHORIZED=0`. A source pin: the branch
 * only runs with an https proxy up, and nothing here boots or binds a port.
 *
 * Run (from packages/backend): npm test -- test/commands/https-trust.test.js
 */
const fs = require('fs');
const path = require('path');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

const COMMANDS = path.join(__dirname, '..', '..', 'dist', 'cli', 'commands');

describe('HTTPS children trust the local certificate', () => {
  test('emulator-and-serve-hand-their-child-the-mkcert-root', async () => {
    for (const file of ['emulator.js', 'serve.js']) {
      const source = fs.readFileSync(path.join(COMMANDS, file), 'utf8');

      assert.strictEqual(source.includes('NODE_EXTRA_CA_CERTS'), true, `${file} hands its child the trust variable`);
      assert.strictEqual(source.includes('mkcertCaRootPem'), true, `${file} resolves the root through devkit's one lookup`);
    }
  });
});
