/**
 * Test: the children of `omega emulator` and `omega serve` TRUST the local
 * certificate: internal calls loop back through the mkcert TLS proxy, so the
 * child gets the mkcert root through `NODE_EXTRA_CA_CERTS` (devkit's
 * `mkcertCaRootPem`), the variable an `omega dev` leg gets, and VERIFIES rather
 * than skipping with `NODE_TLS_REJECT_UNAUTHORIZED=0`. Nothing here boots or
 * binds a port: the emulator's half reads the env a boot builds, and serve's is
 * a source pin, since its branch only runs with an https proxy up.
 *
 * Run (from packages/backend): npm test -- test/commands/https-trust.test.js
 */
const fs = require('fs');
const path = require('path');
const assert = require('node:assert/strict');
const { describe, test, ownEnv } = require('@omega.js/backend/test');
const { stackEnv } = require('../../dist/cli/utils/stack-env.js');
const { mkcertCaRootPem } = require('../../dist/vendor/devkit/local-https.js');

const COMMANDS = path.join(__dirname, '..', '..', 'dist', 'cli', 'commands');

describe('HTTPS children trust the local certificate', () => {
  test('serve-hands-its-child-the-mkcert-root', () => {
    const source = fs.readFileSync(path.join(COMMANDS, 'serve.js'), 'utf8');

    assert.strictEqual(source.includes('NODE_EXTRA_CA_CERTS'), true, 'serve.js hands its child the trust variable');
    assert.strictEqual(source.includes('mkcertCaRootPem'), true, 'serve.js resolves the root through devkit\'s one lookup');
  });

  test('an-emulator-boot-hands-its-child-the-mkcert-root-behind-the-proxy-alone-and-the-shells-own-value-wins', (t) => {
    // The child's env of one boot, whose temp folder goes as the case ends.
    const bootEnv = (shell, https) => {
      const shellEnv = ownEnv({ NODE_EXTRA_CA_CERTS: shell, NODE_TLS_REJECT_UNAUTHORIZED: undefined });
      const { env, removeTemp } = stackEnv({}, { https, warn: () => {}, env: shellEnv });
      t.after(removeTemp);
      return env;
    };
    const root = mkcertCaRootPem({ env: ownEnv(['NODE_EXTRA_CA_CERTS']) });

    // Verification is switched off only on a machine with no root to trust.
    const behindProxy = bootEnv(undefined, true);
    assert.deepStrictEqual([behindProxy.NODE_EXTRA_CA_CERTS, behindProxy.NODE_TLS_REJECT_UNAUTHORIZED], root ? [root, undefined] : [undefined, '0']);
    assert.strictEqual(bootEnv('/shell/root.pem', true).NODE_EXTRA_CA_CERTS, '/shell/root.pem');
    assert.strictEqual(bootEnv(undefined, false).NODE_EXTRA_CA_CERTS, undefined);
  });
});
