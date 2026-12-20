/**
 * The Firebase service-account key a target deploys with: the target's own file,
 * else the brand's secrets folder, and a folder of that name is no key.
 */
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, writeTree } = require('@omega.js/devkit/test');
const { resolveServiceAccountPath, SERVICE_ACCOUNT_REL } = require('../../../src/service-account.js');

describe('service-account', () => {
  test('a folder named like the target\'s key never hides the brand\'s', () => {
    const brandRoot = writeTree({
      'config/omega.json5': `{ brand: { id: 'fixture' } }`,
      [SERVICE_ACCOUNT_REL]: '{}',
      'targets/backend/service-account.json/notes.md': 'a folder',
    }, 'omega-service-account-');

    assert.strictEqual(resolveServiceAccountPath(path.join(brandRoot, 'targets', 'backend')), path.join(brandRoot, SERVICE_ACCOUNT_REL));
  });
});
