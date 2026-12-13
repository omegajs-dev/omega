// Validates the framework default config (src/defaults/config/omega.json5) parses as
// JSON5 and, RESOLVED for the desktop target via @omega.js/config, has all the keys
// the framework code reads. The cases are steps of one flow: the raw file and the
// resolved config are each loaded once and reused through `state` by the rest.

require('../../../dist/vendor/devkit/test/temp-home.js');
const path = require('path');
const fs = require('fs');
const JSON5 = require('json5');
const { loadConfig } = require('../../../dist/vendor/config/index.js');

const build = require('../../../dist/build.js');
const assert = require('node:assert/strict');
const { describe, test, steps } = require('@omega.js/desktop/test');
const root = build.getRootPath('main');
const defaultsDir = path.join(root, 'dist', 'defaults');
const defaultConfigPath = path.join(defaultsDir, 'config', 'omega.json5');

describe('Default config schema (omega.json5)', () => {
  const state = {};
  const step = steps();

  test('default config file exists', step(() => {
    assert.ok(fs.existsSync(defaultConfigPath));
    state.raw = fs.readFileSync(defaultConfigPath, 'utf8');
  }));

  test('parses as JSON5', step(() => {
    state.rawCfg = JSON5.parse(state.raw);
    assert.ok(state.rawCfg);
  }));

  test('is JSON5 syntax (rejects strict JSON parse)', step(() => {
    let strictFailed = false;
    try { JSON.parse(state.raw); } catch (e) { strictFailed = true; }
    assert.ok(strictFailed);
  }));

  test('resolves for the desktop target with ZERO validation errors', step(() => {
    const { config, errors, enabled } = loadConfig(defaultsDir, 'desktop');
    assert.deepStrictEqual(errors, []);
    assert.strictEqual(enabled, true);
    state.cfg = config;
  }));

  test('raw file: shared sections at the top level, desktop settings under targets.desktop', step(() => {
    const raw = state.rawCfg;
    assert.ok(raw.brand);
    assert.ok(raw.targets.desktop);
    // Desktop-scoped blocks must NOT sit at the raw top level.
    assert.strictEqual(raw.app, undefined);
    assert.strictEqual(raw.platforms, undefined);
    assert.strictEqual(raw.startup, undefined);
  }));

  test('resolved: has brand block with id + name', step(() => {
    assert.ok(state.cfg.brand);
    assert.ok(state.cfg.brand.id);
    assert.ok(state.cfg.brand.name);
  }));

  test('resolved: has app block (appId + productName may be null: derived from brand)', step(() => {
    // appId and productName are derived from brand.id / brand.name at config-load
    // time (build.getConfig). The raw scaffold leaves them null on purpose so the
    // user only sets brand.{id,name} once. The `app` block itself must exist for
    // copyright + any future explicit overrides.
    assert.ok(state.cfg.app);
    assert.strictEqual('appId' in state.cfg.app, true);
    assert.strictEqual('productName' in state.cfg.app, true);
  }));

  test('resolved: has autoUpdate block', step(() => {
    assert.ok(state.cfg.autoUpdate);
    assert.strictEqual(typeof state.cfg.autoUpdate.enabled, 'boolean');
  }));

  test('tray / menu / context-menu have NO config block (paths are conventional)', step(() => {
    // Tray, menu, and context-menu use fixed conventional paths
    // (src/integrations/{tray,menu,context-menu}/index.js). Disabling is a runtime
    // call (omega.tray.disable() etc.), not a config flag. Config carries no entry
    // for these in v1: guard against re-introducing one accidentally.
    assert.strictEqual(state.cfg.tray, undefined);
    assert.strictEqual(state.cfg.menu, undefined);
    assert.strictEqual(state.cfg.contextMenu, undefined);
  }));

  test('has NO `windows` block: windows are created from main.js (lazy)', step(() => {
    // @omega.js/desktop creates no window on its own. The `windows` config block is optional:
    // a consumer adds it only to override defaults persistently, and the default config ships without one.
    assert.ok(!state.cfg.windows);
  }));

  test('resolved: has platforms.windows.signing block (Windows-specific signing config)', step(() => {
    assert.ok(state.cfg.platforms);
    assert.ok(state.cfg.platforms.windows);
    assert.ok(state.cfg.platforms.windows.signing);
    assert.ok(['self-hosted', 'cloud', 'local'].includes(state.cfg.platforms.windows.signing.strategy), `expected ${JSON.stringify(['self-hosted', 'cloud', 'local'])} to include ${JSON.stringify(state.cfg.platforms.windows.signing.strategy)}`);
  }));

  test('has NO deepLinks config block (scheme = brand.id, routes are runtime)', step(() => {
    // deep-link scheme is auto-derived from brand.id; routes register at runtime via
    // omega.deepLink.on(). Guard against re-introducing a config block.
    assert.strictEqual(state.cfg.deepLinks, undefined);
  }));
});
