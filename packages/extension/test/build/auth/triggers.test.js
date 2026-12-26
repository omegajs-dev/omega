// The extension's click triggers, pinned by SOURCE: a legacy class name anywhere in the source
// fails. What a click does: `omega-account` is runtime/website-address.test.js's, `omega-signin`
// sign-in.test.js's.

const path = require('path');
const fs = require('fs');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/extension/test');

const SRC = path.join(__dirname, '..', '..', '..', 'dist');
const LEGACY_CLASSES = ['auth-signin-btn', 'auth-signout-btn', 'uj-password-toggle'];

describe('click triggers: one name each', () => {
  test('no legacy trigger class sits anywhere in the extension source', () => {
    const offenders = [];
    for (const entry of fs.readdirSync(SRC, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !/\.(js|html)$/.test(entry.name)) { continue; }
      const file = path.join(entry.parentPath, entry.name);
      // The framework's own sources only; `defaults/` is consumer scaffold markup,
      // swept the same way. Skipped: node_modules and the vendored packages (not
      // ours), and the test tree (it NAMES the legacy classes on purpose).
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
