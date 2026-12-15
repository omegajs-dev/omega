/**
 * Shipped-docs structure test: @omega.js/manager, the package every brand
 * installs, carries the whole docs tree and the one-line AGENTS.md that imports
 * its map, and no copy of the Claude plugin: a machine gets that from GitHub.
 * No other publishable ships docs.
 *
 * Each package is REALLY packed (`npm pack` into a temp dir, running its own
 * prepare and so the devkit vendor lane) and the tarball listing is asserted.
 *
 * Run: npm test -- scripts/vendor-docs.test.js
 */
const assert = require('node:assert/strict');
const { describe, test, mkTmp, runOk, SPAWN_TIMEOUT, trackedFiles } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const { HOST_PACKAGE, MAP_FILE } = require(path.join(ROOT, 'packages', 'devkit', 'tools', 'vendor-docs.js'));
const { PUBLISHABLES } = require('./release-check.js');

// One pack per package is the expensive part: pack once, share the listing.
const listings = new Map();

// A pack runs the package's prepare. The case that packs has a limit past it, so a slow pack reports its own.
const PACK_TIMEOUT = SPAWN_TIMEOUT * 2;
const PACK_CASE_TIMEOUT = PACK_TIMEOUT + SPAWN_TIMEOUT;

/**
 * Pack a package for real and return its tarball's file list (package/-relative).
 * @param {string} short - Package short name ('web', 'manager', ...)
 * @returns {string[]}
 */
function packedFiles(short) {
  if (listings.has(short)) {
    return listings.get(short);
  }

  const cwd = path.join(ROOT, 'packages', short);
  const destination = mkTmp(`omega-pack-${short}-`);
  runOk('npm', ['pack', '--pack-destination', destination], { cwd, timeout: PACK_TIMEOUT });

  const tarball = fs.readdirSync(destination).find((file) => file.endsWith('.tgz'));
  assert.ok(tarball, `npm pack produced no tarball for ${short}`);

  const files = runOk('tar', ['-tzf', path.join(destination, tarball)]).split('\n').filter(Boolean).map((entry) => entry.replace(/^package\//, ''));
  listings.set(short, files);
  return files;
}

describe('vendor-docs', () => {
  test('vendor-docs: the manager ships AGENTS.md and the map it imports, inside the whole docs tree', { timeout: PACK_CASE_TIMEOUT }, () => {
    const files = packedFiles(HOST_PACKAGE);
    const agents = fs.readFileSync(path.join(ROOT, 'packages', HOST_PACKAGE, 'AGENTS.md'), 'utf8').trim();

    assert.ok(files.includes('AGENTS.md'), 'the one-line AGENTS.md ships');
    assert.ok(files.includes(agents.slice(1)), `the file it imports (${agents}) ships beside it`);
    assert.strictEqual(agents.slice(1), MAP_FILE.split(path.sep).join('/'));

    const sourceDocs = trackedFiles(ROOT, ['docs']);
    const missing = sourceDocs.filter((file) => !files.includes(file));
    assert.deepStrictEqual(missing, [], 'every doc ships at the same path');
  });

  test('the packed manager holds no claude-plugin/ and no .claude-plugin/, and still holds docs/', { timeout: PACK_CASE_TIMEOUT }, () => {
    const files = packedFiles(HOST_PACKAGE);

    assert.deepStrictEqual(files.filter((file) => file.startsWith('claude-plugin/')), [], 'no vendored plugin');
    assert.deepStrictEqual(files.filter((file) => file.startsWith('.claude-plugin/')), [], 'no package-root marketplace');
    assert.ok(files.includes('docs/omega.md'), 'the docs tree still ships');
    assert.ok(files.filter((file) => file.startsWith('docs/')).length > 10, 'the whole docs tree, not a stub');
  });

  for (const short of PUBLISHABLES.filter((name) => name !== HOST_PACKAGE)) {
    test(`vendor-docs: @omega.js/${short} ships no docs`, { timeout: PACK_CASE_TIMEOUT }, () => {
      assert.deepStrictEqual(packedFiles(short).filter((file) => file.startsWith('docs/')), []);
    });
  }

  test('vendor-docs: everything the lane writes is generated: gitignored, never a committed file', { timeout: PACK_CASE_TIMEOUT }, () => {
    packedFiles(HOST_PACKAGE);
    const status = runOk('git', ['status', '--porcelain', '--', `packages/${HOST_PACKAGE}/docs`], { cwd: ROOT });
    assert.strictEqual(status.trim(), '', 'vendored docs must be gitignored and never a committed file');
  });
});
