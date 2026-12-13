/**
 * Every framework's own default config (the file a framework layers under a
 * brand, or scaffolds into one) loads STRICTLY with zero errors, through each
 * target it declares: a consumer never inherits a legacy shape from us.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');
const { takeScratchHome } = require('@omega.js/devkit/test/scratch-home');
const fs = require('node:fs');
const path = require('node:path');
const JSON5 = require('json5');

const { loadConfig, TARGETS } = require('../../src/index.js');

const PACKAGES = path.join(__dirname, '..', '..', '..');
const DEFAULT_CONFIGS = [
  'backend/templates',
  'desktop/src/defaults',
  'extension/src/defaults',
  'web/scaffold',
];

describe('framework-defaults', () => {
  test('each framework default config loads with zero errors, whole-file and per declared target', (t) => {
    // A load records its brand in the machine registry: keep that off the real one
    t.after(takeScratchHome());

    for (const relative of DEFAULT_CONFIGS) {
      const dir = path.join(PACKAGES, relative);
      const raw = JSON5.parse(fs.readFileSync(path.join(dir, 'config', 'omega.json5'), 'utf8'));
      const types = new Set(Object.values(raw.targets || {}).map((entry) => entry && entry.type).filter((type) => TARGETS.includes(type)));

      for (const target of [undefined, ...types]) {
        const { errors } = loadConfig(dir, target);
        assert.deepStrictEqual(errors, [], `${relative} (${target || 'whole file'}): ${errors.join(' | ')}`);
      }
    }
  });
});
