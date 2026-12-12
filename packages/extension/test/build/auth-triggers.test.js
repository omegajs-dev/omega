// Build-layer pin for the extension's click triggers: `omega-signin` and
// `omega-account` are the extension's OWN, registered on the page context's own
// `omega.triggers` (the client's shared registry), never a hand-rolled `document`
// listener, and both open the brand site through `omega.auth.openPage()`. Pinned by
// SOURCE, like global-handlers / cache-warming / verts-binding: a legacy class name
// anywhere in the source, or a hand-rolled listener coming back, both fail.

const path = require('path');
const fs = require('fs');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/extension/test');

const SRC = path.join(__dirname, '..', '..', 'dist');
const AUTH_HELPERS = fs.readFileSync(path.join(SRC, 'lib', 'auth-helpers.js'), 'utf8');
const LEGACY_CLASSES = ['auth-signin-btn', 'auth-signout-btn', 'uj-password-toggle'];

describe('click triggers: omega-signin / omega-account ride the shared registry (#16, #122)', () => {
  test('setupAuthEventListeners registers the `signin` trigger on omega.triggers, no hand-rolled listener', () => {
    // The instance's registry, never an imported one
    assert.strictEqual(AUTH_HELPERS.includes('registerTrigger'), false);
    assert.strictEqual(AUTH_HELPERS.includes('modules/triggers.js'), false);

    const fnSource = AUTH_HELPERS.slice(AUTH_HELPERS.indexOf('export function setupAuthEventListeners'));
    assert.strictEqual(fnSource.includes("omega.triggers.register('signin', () => omega.auth.openPage());"), true);
    // The trigger class is the registry's to spell, never written by hand.
    assert.strictEqual(fnSource.includes('omega-signin'), false);
    assert.strictEqual(fnSource.includes('addEventListener'), false);
  });

  test('setupAuthEventListeners registers the `account` trigger, opening /account on the brand site', () => {
    const fnSource = AUTH_HELPERS.slice(AUTH_HELPERS.indexOf('export function setupAuthEventListeners'));
    // Same resolver as signin: brand.url + tabs.create, only the path differs.
    assert.strictEqual(fnSource.includes("omega.triggers.register('account', () => omega.auth.openPage({ path: '/account' }));"), true);
    // The trigger class is the registry's to spell, never written by hand.
    assert.strictEqual(fnSource.includes('omega-account'), false);
  });

  // The page contexts register the triggers once they boot
  test('the page class wires the triggers with its own instance', () => {
    assert.strictEqual(fs.readFileSync(path.join(SRC, 'page-context.js'), 'utf8').includes('setupAuthEventListeners(this);'), true);
  });

  test('no legacy trigger class survives anywhere in the extension source', () => {
    const offenders = [];
    for (const entry of fs.readdirSync(SRC, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !/\.(js|html)$/.test(entry.name)) { continue; }
      const file = path.join(entry.parentPath, entry.name);
      // The framework's own sources only; `defaults/` is consumer scaffold markup,
      // swept the same way. Skipped: node_modules and the vendored packages (not
      // ours), and the test tree (it NAMES the retired classes on purpose).
      if (file.includes(`${path.sep}node_modules${path.sep}`)) { continue; }
      if (file.startsWith(path.join(SRC, 'vendor') + path.sep)) { continue; }
      if (file.startsWith(path.join(SRC, 'test') + path.sep)) { continue; }
      const contents = fs.readFileSync(file, 'utf8');
      for (const name of LEGACY_CLASSES) {
        if (contents.includes(name)) { offenders.push(`${path.relative(SRC, file)} → ${name}`); }
      }
    }
    assert.deepStrictEqual(offenders, []);
  });
});
