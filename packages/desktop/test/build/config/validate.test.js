// Build-layer tests for @omega.js/desktop's config-validation surface. The engine
// semantics are deep-tested in the config package's own suite; here we prove the
// vendored package loads from dist, the desktop refinements apply, and the shipped
// defaults stay compatible with the shared schema.

const { validateConfig, runSchema, formatErrors, loadConfig } = require('../../../dist/vendor/config/index.js');

const path = require('path');
const build = require('../../../dist/build.js');
const assert = require('node:assert/strict');
const { describe, test, steps } = require('@omega.js/desktop/test');
const root = build.getRootPath('main');

// Minimal "good" config: passes every required check.
const VALID = {
  brand: { id: 'myapp', name: 'MyApp' },
};

describe('config validation: @omega.js/config integration', () => {
  const step = steps();

  test('package loads with the full validation surface', step(() => {
    assert.strictEqual(typeof validateConfig, 'function');
    assert.strictEqual(typeof runSchema, 'function');
    assert.strictEqual(typeof formatErrors, 'function');
  }));

  test('minimal valid config passes the shared schema', step(() => {
    const { errors } = validateConfig(VALID, { target: 'desktop' });
    assert.deepStrictEqual(errors, []);
  }));

  test('missing brand.id / brand.name are reported', step(() => {
    const { errors } = validateConfig({}, { target: 'desktop' });
    assert.strictEqual(errors.some((e) => e.includes('brand.id is required')), true);
    assert.strictEqual(errors.some((e) => e.includes('brand.name is required')), true);
  }));

  test('desktop refinements apply only with target: desktop', step(() => {
    const cfg = { ...VALID, startup: { mode: 'tray-only' } };
    // Without a target, startup.mode is a key nobody declared: the strict schema names it.
    assert.deepStrictEqual(validateConfig(cfg).errors.map((e) => e.split(' ')[0]), ['config.startup.mode']);
    // With the desktop target, the enum refinement fires.
    const { errors } = validateConfig(cfg, { target: 'desktop' });
    assert.strictEqual(errors.some((e) => e.includes('startup.mode') && e.includes('not allowed')), true);
  }));

  test('platforms.windows.signing.strategy enum enforced under desktop', step(() => {
    const cfg = { ...VALID, platforms: { windows: { signing: { strategy: 'banana' } } } };
    const { errors } = validateConfig(cfg, { target: 'desktop' });
    assert.strictEqual(errors.some((e) => e.includes('platforms.windows.signing.strategy')), true);
  }));

  // Taken as it is, each refused one would hide nothing and say nothing.
  test('startup.privateFlags takes a flag as it is typed, and names itself for any other entry or a value that is no list', step(() => {
    const errorsOf = (privateFlags) => validateConfig({ ...VALID, startup: { privateFlags } }, { target: 'desktop' }).errors;

    for (const taken of ['--pair', '-p', '--pair-code']) {
      assert.deepStrictEqual(errorsOf([taken]), [], taken);
    }
    for (const refused of [['pair'], ['--pair='], ['--pair code'], ['--'], '--pair']) {
      assert.match(errorsOf(refused).join('\n'), /startup\.privateFlags/, JSON.stringify(refused));
    }
  }));

  test('secret-shaped keys are validation errors', step(() => {
    const { errors } = validateConfig({ ...VALID, updaterSecret: 'x' }, { target: 'desktop' });
    assert.strictEqual(errors.some((e) => e.includes('looks like a secret')), true);
  }));

  // The boot (main.js) validates a BAKED config, which carries the build
  // facts; only `decorated: true` declares them.
  test('a baked config passes as decorated, and its build facts fail an authored load', step(() => {
    const baked = { ...VALID, runtime: 'electron', environment: 'production', version: '1.0.0', buildTime: 1, target: 'desktop' };
    assert.deepStrictEqual(validateConfig(baked, { target: 'desktop', decorated: true }).errors, []);
    const authored = validateConfig(baked, { target: 'desktop' }).errors.map((e) => e.split(' ')[0]);
    assert.deepStrictEqual(authored, ['config.runtime', 'config.environment', 'config.version', 'config.buildTime', 'config.target']);
  }));

  test('formatErrors renders a numbered block', step(() => {
    assert.strictEqual(formatErrors([]), '');
    assert.strictEqual(formatErrors(['a', 'b']), '  1. a\n  2. b');
  }));

  test('@omega.js/desktop shipped defaults resolve + validate clean for desktop', step(() => {
    // Anything failing here means our defaults are incompatible with the shared schema.
    const { errors, enabled } = loadConfig(path.join(root, 'dist', 'defaults'), 'desktop');
    assert.deepStrictEqual(errors, []);
    assert.strictEqual(enabled, true);
  }));
});
