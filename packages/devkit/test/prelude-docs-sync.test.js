/**
 * Unit tests for src/preludes/docs-sync.js: before every verb, a brand whose
 * @omega.js/manager is a local checkout gets that manager's docs/ synced from
 * the monorepo's docs/, writing only what changed. A published manager, and an
 * invocation outside a brand, are left alone.
 *
 * Fixtures are a miniature monorepo whose packages/devkit links to the REAL
 * devkit, so the prelude runs the real docs lane.
 */

const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const docsSync = require('../src/preludes/docs-sync.js');
const { PRELUDES } = require('../src/preludes/index.js');

const DEVKIT = path.join(__dirname, '..');

function tmpdir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'omega-docs-sync-'));
}

// A monorepo (docs/ + a manager package + the real devkit) and a brand whose
// node_modules/@omega.js/manager links into it.
function linkedBrand() {
  const root = tmpdir();
  const monorepo = path.join(root, 'omega');
  const manager = path.join(monorepo, 'packages', 'manager');
  fs.mkdirSync(path.join(monorepo, 'docs', 'shared'), { recursive: true });
  fs.mkdirSync(manager, { recursive: true });
  fs.writeFileSync(path.join(monorepo, 'package.json'), JSON.stringify({ name: 'omega' }));
  fs.writeFileSync(path.join(manager, 'package.json'), JSON.stringify({ name: '@omega.js/manager' }));
  fs.symlinkSync(DEVKIT, path.join(monorepo, 'packages', 'devkit'));
  fs.writeFileSync(path.join(monorepo, 'docs', 'omega.md'), '# the map\n');
  fs.writeFileSync(path.join(monorepo, 'docs', 'shared', 'config.md'), '# config\n');

  const brand = path.join(root, 'brand');
  fs.mkdirSync(path.join(brand, 'node_modules', '@omega.js'), { recursive: true });
  fs.symlinkSync(manager, path.join(brand, 'node_modules', '@omega.js', 'manager'));
  return { monorepo, manager, brand };
}

describe('prelude-docs-sync', () => {
  test('docs-sync: it is on the boot list for every verb', () => {
    assert.ok(PRELUDES.includes(docsSync));
    assert.strictEqual(docsSync.verbs, 'all');
  });

  test('docs-sync: a linked manager is synced, and a re-run writes only what changed', () => {
    const { monorepo, manager, brand } = linkedBrand();
    const lines = [];
    const log = (line) => lines.push(line);

    assert.deepStrictEqual(docsSync.run({ brandRoot: brand, log }).written.sort(), ['omega.md', 'shared/config.md']);
    assert.strictEqual(fs.readFileSync(path.join(manager, 'docs', 'omega.md'), 'utf8'), '# the map\n');
    assert.strictEqual(lines.length, 1, 'a sync that wrote something says so in one line');

    const untouched = path.join(manager, 'docs', 'shared', 'config.md');
    const past = new Date('2020-01-01T00:00:00Z');
    fs.utimesSync(untouched, past, past);
    assert.deepStrictEqual(docsSync.run({ brandRoot: brand, log }), { synced: true, written: [], removed: [] });
    assert.strictEqual(lines.length, 1, 'a sync with nothing to do is silent');

    fs.writeFileSync(path.join(monorepo, 'docs', 'omega.md'), '# the map v2\n');
    assert.deepStrictEqual(docsSync.run({ brandRoot: brand, log }).written, ['omega.md']);
    assert.strictEqual(fs.statSync(untouched).mtime.getTime(), past.getTime(), 'the unchanged file is untouched');
  });

  test('docs-sync: with no injected log, the sync line goes to stderr, never stdout', () => {
    const { brand } = linkedBrand();
    const out = [];
    const err = [];
    const original = { log: console.log, error: console.error };
    console.log = (line) => out.push(line);
    console.error = (line) => err.push(line);

    try {
      docsSync.run({ brandRoot: brand });
    } finally {
      console.log = original.log;
      console.error = original.error;
    }

    assert.deepStrictEqual(out, [], 'a verb\'s stdout carries none of the prelude');
    assert.strictEqual(err.length, 1);
    assert.match(err[0], /synced the linked manager's docs/);
  });

  test('docs-sync: a published manager and a run outside a brand are left alone', () => {
    const brand = tmpdir();
    const manager = path.join(brand, 'node_modules', '@omega.js', 'manager');
    fs.mkdirSync(path.join(manager, 'docs'), { recursive: true });
    fs.writeFileSync(path.join(manager, 'package.json'), JSON.stringify({ name: '@omega.js/manager' }));
    fs.writeFileSync(path.join(manager, 'docs', 'omega.md'), '# shipped\n');

    assert.deepStrictEqual(docsSync.run({ brandRoot: brand }), { synced: false, reason: 'published' });
    assert.strictEqual(fs.readFileSync(path.join(manager, 'docs', 'omega.md'), 'utf8'), '# shipped\n');
    assert.deepStrictEqual(docsSync.run({ brandRoot: null }), { synced: false, reason: 'no-brand' });
    assert.deepStrictEqual(docsSync.run({ brandRoot: tmpdir() }), { synced: false, reason: 'no-manager' });
  });
});
