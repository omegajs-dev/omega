// Build-layer tests for lib/theme.js: per-framework theme.id resolution.
// `theme.id` is a SHARED config key, but every framework owns its own theme set,
// so an id this framework has no stylesheet for (a website-only theme) falls back
// to the extension's default theme with ONE warning naming the key and the valid set.

const path = require('path');
const fs   = require('fs');

const { resolveThemeId, DEFAULT_THEME_ID } = require('../../../dist/lib/theme.js');
const assert = require('node:assert/strict');
const { describe, test, mkTmp } = require('@omega.js/extension/test');

// A themes dir shaped like the framework's own: theme dirs plus the `_template`
// scaffold, which is not a selectable theme.
function stageThemes() {
  const tmp = mkTmp('extension-themes-');
  for (const name of ['classy', 'bootstrap', 'newsflash', '_template']) {
    fs.mkdirSync(path.join(tmp, name), { recursive: true });
  }
  return tmp;
}

// Logger that records what it was told (the real ones stamp the identity tag).
function captureLogger() {
  const warnings = [];
  return { warnings, warn: (message) => warnings.push(message), log: () => {} };
}

describe('theme resolution: unknown ids fall back with one actionable warning', () => {
  test('a theme this framework ships resolves to itself, silently', () => {
    const themesDir = stageThemes();
    const logger = captureLogger();

    try {
      assert.strictEqual(resolveThemeId('bootstrap', { themesDir, logger }), 'bootstrap');
      assert.strictEqual(logger.warnings.length, 0);
    } finally {
      fs.rmSync(themesDir, { recursive: true, force: true });
    }
  });

  test('no theme.id at all resolves to the framework default, silently', () => {
    const themesDir = stageThemes();
    const logger = captureLogger();

    try {
      assert.strictEqual(resolveThemeId(undefined, { themesDir, logger }), DEFAULT_THEME_ID);
      assert.strictEqual(logger.warnings.length, 0);
    } finally {
      fs.rmSync(themesDir, { recursive: true, force: true });
    }
  });

  test('an unknown id falls back to the default with ONE warning naming the key, the value, and the valid set', () => {
    const themesDir = stageThemes();
    const logger = captureLogger();

    try {
      assert.strictEqual(resolveThemeId('studymonkey', { themesDir, logger }), DEFAULT_THEME_ID);
      assert.strictEqual(logger.warnings.length, 1);

      const warning = logger.warnings[0];
      assert.ok(warning.includes('theme.id'), `expected ${JSON.stringify(warning)} to include ${JSON.stringify('theme.id')}`);
      assert.ok(warning.includes('studymonkey'), `expected ${JSON.stringify(warning)} to include ${JSON.stringify('studymonkey')}`);
      assert.ok(warning.includes(DEFAULT_THEME_ID), `expected ${JSON.stringify(warning)} to include ${JSON.stringify(DEFAULT_THEME_ID)}`);
      assert.ok(warning.includes('bootstrap'), `expected ${JSON.stringify(warning)} to include ${JSON.stringify('bootstrap')}`);
      assert.ok(warning.includes('newsflash'), `expected ${JSON.stringify(warning)} to include ${JSON.stringify('newsflash')}`);
      // `_template` is a scaffold, never an option to offer
      assert.strictEqual(warning.includes('_template'), false);
    } finally {
      fs.rmSync(themesDir, { recursive: true, force: true });
    }
  });

  test('every resolve site sharing the bad id warns ONCE (sass + bundler, one build)', () => {
    const themesDir = stageThemes();
    const logger = captureLogger();

    try {
      resolveThemeId('brand-only-theme', { themesDir, logger });
      resolveThemeId('brand-only-theme', { themesDir, logger });
      resolveThemeId('brand-only-theme', { themesDir, logger });
      assert.strictEqual(logger.warnings.length, 1);
    } finally {
      fs.rmSync(themesDir, { recursive: true, force: true });
    }
  });

  test('an unreadable themes dir judges nothing: the id passes through unwarned', () => {
    const logger = captureLogger();
    const missing = path.join(mkTmp('extension-themes-'), 'does-not-exist');

    assert.strictEqual(resolveThemeId('classy', { themesDir: missing, logger }), 'classy');
    assert.strictEqual(logger.warnings.length, 0);
  });
});
