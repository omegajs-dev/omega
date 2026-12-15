/**
 * The .env layer stays OPEN: a key outside omega, or a retired one, is a line
 * running code never reads, and loading it never throws. `omega migrate` is
 * the only code that knows an old env name.
 */
const assert = require('node:assert/strict');
const { describe, test, mkTmp, ownEnv } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');

const { loadEnvChain } = require('../../src/index.js');

describe('env-open', () => {
  test('loadEnvChain: a retired env key loads like any other line, never a throw', () => {
    const env = ownEnv(['ENVOPEN_KEEP', 'EDGE_PRODUCT_ID', 'OAUTH2_GOOGLE_CLIENT_ID']);
    const envPath = path.join(mkTmp('omega-env-open-'), '.env');
    fs.writeFileSync(envPath, 'ENVOPEN_KEEP="kept"\nEDGE_PRODUCT_ID="11111111-2222-3333-4444-555555555555"\nOAUTH2_GOOGLE_CLIENT_ID="old-name"\n');

    assert.deepStrictEqual(loadEnvChain([envPath], { env }), [envPath]);
    assert.strictEqual(env.ENVOPEN_KEEP, 'kept', 'the layer loaded whole');
  });
});
