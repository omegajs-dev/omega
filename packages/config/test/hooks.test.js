/**
 * Owner-hook loader tests for @omega.js/config: call-site-mirroring nested
 * paths (config/hooks/<hookPath>.js), brand-over-company precedence through
 * the ONE inheritance rule (`company: { id }`, #677), absent-hook null, and
 * the loud failures (broken file, a `module.exports` hook, a default export
 * that is not a function, malformed hook path). A hook is an ES module whose
 * default export is the hook function, and an ES module loads once per
 * process, so every case writes its own hook file.
 */
const assert = require('node:assert/strict');
const { describe, test, writeTree } = require('@omega.js/devkit/test');
const { escapeRegex } = require('@omega.js/devkit/escape-regex');
const path = require('node:path');

const { resolveHook, loadHook } = require('../src/index.js');
const { inHome } = require('./_machine-home.js');

// The refusal a hook of the wrong form gets, naming its file, as the regex that finds it.
const refusal = (file) => new RegExp(`${escapeRegex(file)} must be an ES module with one default export \\(`);

describe('hooks', () => {
  // ─── Resolution ───
  test('hooks: nested hook path resolves under the brand root', () => {
    const root = writeTree({
      'brand/config/hooks/account/password.js': 'export default () => "brand-pw";\n',
    }, 'omega-config-hooks-brand-');
    const brandRoot = path.join(root, 'brand');

    assert.strictEqual(resolveHook(brandRoot, 'account/password'), path.join(brandRoot, 'config', 'hooks', 'account', 'password.js'));
  });

  test('hooks: company hook applies when the brand has none, brand wins when both exist', () => {
    const root = writeTree({
      'parent/config/omega.json5': `{ brand: { id: 'acme-co' }, company: { id: 'self' } }`,
      'parent/company/config/hooks/account/password.js': 'export default ({ email }) => `company:${email}`;\n',
      'brand-a/config/omega.json5': `{ brand: { id: 'a' }, company: { id: 'acme-co' } }`,
      'brand-b/config/omega.json5': `{ brand: { id: 'b' }, company: { id: 'acme-co' } }`,
      'brand-b/config/hooks/account/password.js': 'export default ({ email }) => `brand:${email}`;\n',
    }, 'omega-config-hooks-precedence-');
    const brandA = path.join(root, 'brand-a');
    const brandB = path.join(root, 'brand-b');

    const companyRoot = path.join(root, 'parent', 'company');
    // The company tree resolves from the fixture's own home and the parent's line there.
    inHome({
      home: path.join(root, 'home'),
      parent: { id: 'acme-co', root: path.join(root, 'parent'), name: 'Acme Co', url: 'https://acme.test' },
    }, () => {
      // brand-a: no own hook, so the company's applies
      const fromCompany = loadHook(brandA, 'account/password');
      assert.strictEqual(fromCompany.file, path.join(companyRoot, 'config', 'hooks', 'account', 'password.js'));
      assert.strictEqual(fromCompany.fn({ email: 'x@y.z' }), 'company:x@y.z');

      // brand-b: its own hook shadows the company's
      const fromBrand = loadHook(brandB, 'account/password');
      assert.strictEqual(fromBrand.file, path.join(brandB, 'config', 'hooks', 'account', 'password.js'));
      assert.strictEqual(fromBrand.fn({ email: 'x@y.z' }), 'brand:x@y.z');
    });
  });

  test('hooks: absent everywhere returns null (callers fall through to defaults)', () => {
    const root = writeTree({
      'brand/config/omega.json5': `{ brand: { id: 'a' } }`,
    }, 'omega-config-hooks-absent-');

    assert.strictEqual(resolveHook(path.join(root, 'brand'), 'account/password'), null);
    assert.strictEqual(loadHook(path.join(root, 'brand'), 'account/password'), null);
  });

  // ─── Loud failures ───
  test('hooks: a module.exports hook is refused, naming the file and the ES module form', () => {
    const root = writeTree({
      'brand/config/hooks/account/password.js': 'module.exports = () => "old-form-pw";\n',
    }, 'omega-config-hooks-commonjs-');
    const file = path.join(root, 'brand', 'config', 'hooks', 'account', 'password.js');

    assert.throws(() => loadHook(path.join(root, 'brand'), 'account/password'), { message: refusal(file) });
  });

  test('hooks: a default export that is not a function gets the same refusal', () => {
    const root = writeTree({
      'brand/config/hooks/account/password.js': 'export default { nope: true };\n',
    }, 'omega-config-hooks-nonfn-');
    const file = path.join(root, 'brand', 'config', 'hooks', 'account', 'password.js');

    assert.throws(() => loadHook(path.join(root, 'brand'), 'account/password'), { message: refusal(file) });
  });

  test('hooks: a hook that fails to load surfaces the load error naming the file, never silent fallback', () => {
    const root = writeTree({
      'brand/config/hooks/account/password.js': 'this is not javascript {{{\n',
    }, 'omega-config-hooks-broken-');
    const file = path.join(root, 'brand', 'config', 'hooks', 'account', 'password.js');

    assert.throws(() => loadHook(path.join(root, 'brand'), 'account/password'), {
      message: new RegExp(`Hook account/password failed to load \\(${escapeRegex(file)}\\): `),
    });
  });

  test('hooks: malformed hook paths are rejected (traversal, absolute, casing)', () => {
    for (const bad of ['../evil', '/etc/passwd', 'Account/Password', 'account//password', '']) {
      assert.throws(() => resolveHook('/tmp', bad), { message: /Invalid hook path/ });
    }
  });
});
