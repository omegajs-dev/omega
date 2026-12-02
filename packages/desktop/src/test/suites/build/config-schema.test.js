// Validates the framework default config (src/defaults/config/omega.json5) parses as
// JSON5 and — RESOLVED for the desktop target via @omega.js/config — has all the keys
// the framework code reads.
//
// This is a SUITE (sequential, shared state) — the raw file is loaded once by the first
// test, the resolved config once, and both are reused via state by the rest.

require('@omega.js/devkit/test/temp-home');
const path = require('path');
const fs = require('fs');
const JSON5 = require('json5');
const { loadConfig } = require('@omega.js/config');

const build = require('../../../build.js');
const defineCases = require('@omega.js/devkit/test/define-cases');
const root = build.getRootPath('main');
const defaultsDir = path.join(root, 'dist', 'defaults');
const defaultConfigPath = path.join(defaultsDir, 'config', 'omega.json5');

module.exports = defineCases({
  type: 'suite',
  layer: 'build',
  description: 'Default config schema (omega.json5)',
  tests: [
    {
      name: 'default config file exists',
      run: (ctx) => {
        ctx.expect(fs.existsSync(defaultConfigPath)).toBeTruthy();
        ctx.state.raw = fs.readFileSync(defaultConfigPath, 'utf8');
      },
    },
    {
      name: 'parses as JSON5',
      run: (ctx) => {
        ctx.state.rawCfg = JSON5.parse(ctx.state.raw);
        ctx.expect(ctx.state.rawCfg).toBeTruthy();
      },
    },
    {
      name: 'is JSON5 syntax (rejects strict JSON parse)',
      run: (ctx) => {
        let strictFailed = false;
        try { JSON.parse(ctx.state.raw); } catch (e) { strictFailed = true; }
        ctx.expect(strictFailed).toBeTruthy();
      },
    },
    {
      name: 'resolves for the desktop target with ZERO validation errors',
      run: (ctx) => {
        const { config, errors, enabled } = loadConfig(defaultsDir, 'desktop');
        ctx.expect(errors).toEqual([]);
        ctx.expect(enabled).toBe(true);
        ctx.state.cfg = config;
      },
    },
    {
      name: 'raw file: shared sections at the top level, desktop settings under targets.desktop',
      run: (ctx) => {
        const raw = ctx.state.rawCfg;
        ctx.expect(raw.brand).toBeTruthy();
        ctx.expect(raw.targets.desktop).toBeTruthy();
        // Desktop-scoped blocks must NOT sit at the raw top level.
        ctx.expect(raw.app).toBeUndefined();
        ctx.expect(raw.platforms).toBeUndefined();
        ctx.expect(raw.startup).toBeUndefined();
      },
    },
    {
      name: 'resolved: has brand block with id + name',
      run: (ctx) => {
        ctx.expect(ctx.state.cfg.brand).toBeTruthy();
        ctx.expect(ctx.state.cfg.brand.id).toBeTruthy();
        ctx.expect(ctx.state.cfg.brand.name).toBeTruthy();
      },
    },
    {
      name: 'resolved: has app block (appId + productName may be null — derived from brand)',
      run: (ctx) => {
        // appId and productName are derived from brand.id / brand.name at config-load
        // time (build.getConfig). The raw scaffold leaves them null on purpose so the
        // user only sets brand.{id,name} once. The `app` block itself must exist for
        // copyright + any future explicit overrides.
        ctx.expect(ctx.state.cfg.app).toBeTruthy();
        ctx.expect('appId' in ctx.state.cfg.app).toBe(true);
        ctx.expect('productName' in ctx.state.cfg.app).toBe(true);
      },
    },
    {
      name: 'resolved: has autoUpdate block',
      run: (ctx) => {
        ctx.expect(ctx.state.cfg.autoUpdate).toBeTruthy();
        ctx.expect(typeof ctx.state.cfg.autoUpdate.enabled).toBe('boolean');
      },
    },
    {
      name: 'tray / menu / context-menu have NO config block (paths are conventional)',
      run: (ctx) => {
        // Tray, menu, and context-menu use fixed conventional paths
        // (src/integrations/{tray,menu,context-menu}/index.js). Disabling is a runtime
        // call (omega.tray.disable() etc.), not a config flag. Config carries no entry
        // for these in v1 — guard against re-introducing one accidentally.
        ctx.expect(ctx.state.cfg.tray).toBeUndefined();
        ctx.expect(ctx.state.cfg.menu).toBeUndefined();
        ctx.expect(ctx.state.cfg.contextMenu).toBeUndefined();
      },
    },
    {
      name: 'has NO `windows` block — windows are created from main.js (lazy)',
      run: (ctx) => {
        // @omega.js/desktop no longer auto-creates windows. The `windows` config block is optional —
        // consumer adds it only when overriding defaults persistently. Default config
        // ships without one.
        ctx.expect(ctx.state.cfg.windows).toBeFalsy();
      },
    },
    {
      name: 'resolved: has platforms.windows.signing block (Windows-specific signing config)',
      run: (ctx) => {
        ctx.expect(ctx.state.cfg.platforms).toBeTruthy();
        ctx.expect(ctx.state.cfg.platforms.windows).toBeTruthy();
        ctx.expect(ctx.state.cfg.platforms.windows.signing).toBeTruthy();
        ctx.expect(['self-hosted', 'cloud', 'local']).toContain(ctx.state.cfg.platforms.windows.signing.strategy);
      },
    },
    {
      name: 'has NO deepLinks config block (scheme = brand.id, routes are runtime)',
      run: (ctx) => {
        // deep-link scheme is auto-derived from brand.id; routes register at runtime via
        // omega.deepLink.on(). Guard against re-introducing a config block.
        ctx.expect(ctx.state.cfg.deepLinks).toBeUndefined();
      },
    },
  ],
});
