// Build-layer tests for config validation via @omega.js/config — @omega.js/desktop's integration
// surface only. The engine semantics (required/type/match/enum, conditional required,
// secrets, targets sanity) are deep-tested in the config package's own suite; here we
// prove the vendored package loads from dist, the desktop refinements apply, and the
// shipped defaults stay compatible with the shared schema.

require('@omega.js/devkit/test/temp-home');
const { validateConfig, runSchema, formatErrors, loadConfig } = require('@omega.js/config');

const path = require('path');
const build = require('../../../build.js');
const defineCases = require('@omega.js/devkit/test/define-cases');
const root = build.getRootPath('main');

// Minimal "good" config — passes every required check.
const VALID = {
  brand: { id: 'myapp', name: 'MyApp' },
};

module.exports = defineCases({
  type: 'suite',
  layer: 'build',
  description: 'config validation — @omega.js/config integration',
  tests: [
    {
      name: 'package loads with the full validation surface',
      run: (ctx) => {
        ctx.expect(typeof validateConfig).toBe('function');
        ctx.expect(typeof runSchema).toBe('function');
        ctx.expect(typeof formatErrors).toBe('function');
      },
    },
    {
      name: 'minimal valid config passes the shared schema',
      run: (ctx) => {
        const { errors } = validateConfig(VALID, { target: 'desktop' });
        ctx.expect(errors).toEqual([]);
      },
    },
    {
      name: 'missing brand.id / brand.name are reported',
      run: (ctx) => {
        const { errors } = validateConfig({}, { target: 'desktop' });
        ctx.expect(errors.some((e) => e.includes('brand.id is required'))).toBe(true);
        ctx.expect(errors.some((e) => e.includes('brand.name is required'))).toBe(true);
      },
    },
    {
      name: 'desktop refinements apply only with target: desktop',
      run: (ctx) => {
        const cfg = { ...VALID, startup: { mode: 'tray-only' } };
        // Without a target, startup.mode is a key nobody declared: the strict schema names it.
        ctx.expect(validateConfig(cfg).errors.map((e) => e.split(' ')[0])).toEqual(['config.startup.mode']);
        // With the desktop target, the enum refinement fires.
        const { errors } = validateConfig(cfg, { target: 'desktop' });
        ctx.expect(errors.some((e) => e.includes('startup.mode') && e.includes('not allowed'))).toBe(true);
      },
    },
    {
      name: 'platforms.windows.signing.strategy enum enforced under desktop',
      run: (ctx) => {
        const cfg = { ...VALID, platforms: { windows: { signing: { strategy: 'banana' } } } };
        const { errors } = validateConfig(cfg, { target: 'desktop' });
        ctx.expect(errors.some((e) => e.includes('platforms.windows.signing.strategy'))).toBe(true);
      },
    },
    {
      name: 'secret-shaped keys are validation errors',
      run: (ctx) => {
        const { errors } = validateConfig({ ...VALID, updaterSecret: 'x' }, { target: 'desktop' });
        ctx.expect(errors.some((e) => e.includes('looks like a secret'))).toBe(true);
      },
    },
    {
      // The boot (main.js) and the audit validate a BAKED config, which carries
      // the build facts; only `decorated: true` declares them.
      name: 'a baked config passes as decorated, and its build facts fail an authored load',
      run: (ctx) => {
        const baked = { ...VALID, runtime: 'electron', environment: 'production', version: '1.0.0', buildTime: 1, target: 'desktop' };
        ctx.expect(validateConfig(baked, { target: 'desktop', decorated: true }).errors).toEqual([]);
        const authored = validateConfig(baked, { target: 'desktop' }).errors.map((e) => e.split(' ')[0]);
        ctx.expect(authored).toEqual(['config.runtime', 'config.environment', 'config.version', 'config.buildTime', 'config.target']);
      },
    },
    {
      name: 'formatErrors renders a numbered block',
      run: (ctx) => {
        ctx.expect(formatErrors([])).toBe('');
        ctx.expect(formatErrors(['a', 'b'])).toBe('  1. a\n  2. b');
      },
    },
    {
      name: '@omega.js/desktop shipped defaults resolve + validate clean for desktop',
      run: (ctx) => {
        // Anything failing here means our defaults are incompatible with the shared schema.
        const { errors, enabled } = loadConfig(path.join(root, 'dist', 'defaults'), 'desktop');
        ctx.expect(errors).toEqual([]);
        ctx.expect(enabled).toBe(true);
      },
    },
  ],
});
