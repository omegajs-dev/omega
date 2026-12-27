/**
 * The Firebase service-account key a target deploys with: the target's own file,
 * else the brand's secrets folder, never the company's, and a folder of that name
 * is no key.
 */
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, writeTree } = require('@omega.js/devkit/test');
const { recordBrand, resolveCompanyRoot } = require('@omega.js/config');
const { resolveServiceAccountPath } = require('../../../src/service-account.js');

// Where `omega manage` saves the key of a brand's Firebase project
const BRAND_KEY = path.join('.omega', 'secrets', 'service-account.json');

describe('service-account', () => {
  test('the target\'s own key is used over the brand\'s', () => {
    const brandRoot = writeTree({
      'config/omega.json5': `{ brand: { id: 'fixture' } }`,
      [BRAND_KEY]: '{}',
      'targets/backend/service-account.json': '{}',
    }, 'omega-service-account-');
    const target = path.join(brandRoot, 'targets', 'backend');

    assert.strictEqual(resolveServiceAccountPath(target), path.join(target, 'service-account.json'));
  });

  test('a folder named like the target\'s key never hides the brand\'s', () => {
    const brandRoot = writeTree({
      'config/omega.json5': `{ brand: { id: 'fixture' } }`,
      [BRAND_KEY]: '{}',
      'targets/backend/service-account.json/notes.md': 'a folder',
    }, 'omega-service-account-');

    assert.strictEqual(resolveServiceAccountPath(path.join(brandRoot, 'targets', 'backend')), path.join(brandRoot, BRAND_KEY));
  });

  test('a key in the company\'s folder alone is no target\'s key: it opens another project', () => {
    const root = writeTree({
      'parent/config/omega.json5': `{ brand: { id: 'parent-brand' }, company: { id: 'self' } }`,
      [path.join('parent', 'company', BRAND_KEY)]: '{}',
      'child/config/omega.json5': `{ brand: { id: 'child-brand' }, company: { id: 'parent-brand' } }`,
      'child/targets/backend/package.json': '{}',
    }, 'omega-service-account-company-');
    // The lookup takes no env, so the company goes on the list in this suite's own omega home
    recordBrand({ id: 'parent-brand', root: path.join(root, 'parent') });
    const brandRoot = path.join(root, 'child');
    assert.strictEqual(resolveCompanyRoot(brandRoot), path.join(root, 'parent', 'company'), 'the brand reaches its company\'s folder');

    assert.strictEqual(resolveServiceAccountPath(path.join(brandRoot, 'targets', 'backend')), null);
  });
});
