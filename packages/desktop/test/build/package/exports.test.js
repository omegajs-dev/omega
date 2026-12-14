// Verifies all package.json `exports` resolve to valid module files.

const path = require('path');
const fs = require('fs');

const build = require('../../../dist/build.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/desktop/test');
const pkg = build.getPackage('main');
const root = build.getRootPath('main');

describe('Package exports', () => {
  test('all exported subpaths resolve to existing files', () => {
    // A door that ships types is an object naming them beside its module: both are files it needs.
    const entries = Object.entries(pkg.exports)
      .flatMap(([subpath, entry]) => (typeof entry === 'string' ? [entry] : Object.values(entry)).map((target) => [subpath, target]));
    assert.ok(entries.length > (0));

    for (const [subpath, target] of entries) {
      const filePath = path.join(root, target);
      if (!fs.existsSync(filePath)) {
        throw new Error(`Export "${subpath}" → ${target} does not exist on disk.`);
      }
    }
  });

  // main and preload load anywhere and export their instance; the renderer
  // needs its preload's window.desktop, so omega.test.js loads it with one
  test('main / preload / build all loadable', () => {
    const fromDist = (subpath) => path.join(root, 'dist', subpath);
    assert.strictEqual(typeof require(fromDist('main.js')), 'object');
    assert.strictEqual(typeof require(fromDist('preload.js')), 'object');
    assert.strictEqual(typeof require(fromDist('build.js')), 'object');
  });

  test('every lib module exports a singleton or constructor', () => {
    const libDir = path.join(root, 'dist', 'lib');
    // Skip leading-underscore files: they're internal utilities (mixins, helpers)
    // shared between libs, not Electron-feature singletons.
    const files = fs.readdirSync(libDir).filter((f) => f.endsWith('.js') && !f.startsWith('_'));
    assert.ok(files.length > (0));

    for (const file of files) {
      const mod = require(path.join(libDir, file));
      if (mod === null || mod === undefined) {
        throw new Error(`lib/${file} exports null/undefined`);
      }
      // Loggers are constructors; everything else is a singleton object with initialize()
      const isLogger = file.startsWith('logger');
      if (!isLogger && typeof mod.initialize !== 'function') {
        throw new Error(`lib/${file} singleton missing initialize() method`);
      }
    }
  });
});
