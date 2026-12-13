/**
 * paths.js — the packaged content locations the engine and build entry
 * points default to, and the @omega.js/client entry resolution the esbuild
 * alias points at. Every path must exist IN the package (a published tarball
 * ships them under `files`), and the client resolution must fail with the
 * reinstall instruction rather than a bare MODULE_NOT_FOUND.
 */
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const assert = require('node:assert/strict');
const { describe, test, mkTmp } = require('@omega.js/web/test');

const { PATHS, resolveClientEntry } = require('../../dist/paths.js');

const { WEB, CORE_DIR, THEMES_DIR } = require('../lib/web-target.js');

describe('paths', () => {
  test('PATHS points at the packaged dirs, all of which exist', () => {
    assert.deepStrictEqual(PATHS, {
      themes: THEMES_DIR,
      core: CORE_DIR,
      defaults: path.join(WEB, 'defaults'),
      scaffold: path.join(WEB, 'scaffold'),
      runtime: path.join(WEB, 'runtime'),
      translations: path.join(WEB, 'translations'),
    });

    for (const [name, dir] of Object.entries(PATHS)) {
      assert.ok(fs.existsSync(dir), `${name} dir ships in the package`);
      assert.ok(fs.statSync(dir).isDirectory(), `${name} is a directory`);
    }
  });

  test('every packaged dir is declared in package.json files: a tarball must carry them', () => {
    const files = JSON.parse(fs.readFileSync(path.join(WEB, 'package.json'), 'utf8')).files;

    for (const name of Object.keys(PATHS)) {
      assert.ok(files.includes(`${name}/`), `${name}/ is published`);
    }
  });

  test('resolveClientEntry resolves the @omega.js/client entry module', () => {
    const entry = resolveClientEntry();

    assert.strictEqual(path.isAbsolute(entry), true);
    assert.strictEqual(fs.existsSync(entry), true);
    assert.strictEqual(entry, require.resolve('@omega.js/client'));
  });

  test('an unresolvable client tells the consumer to reinstall, not MODULE_NOT_FOUND', () => {
    // Prove the catch branch against the REAL resolver: the module runs from a
    // temp dir outside any node_modules tree, so @omega.js/client genuinely
    // cannot resolve: the missing-install condition, not a stubbed one. The
    // package root it reads comes along, laid out as the package ships it.
    const dir = mkTmp('omega-web-paths-');
    fs.mkdirSync(path.join(dir, 'dist', 'utils'), { recursive: true });
    for (const file of ['package.json', 'dist/paths.js', 'dist/utils/package-root.js']) {
      fs.copyFileSync(path.join(WEB, file), path.join(dir, file));
    }

    const result = spawnSync(process.execPath, [
      '-e',
      `require(${JSON.stringify(path.join(dir, 'dist', 'paths.js'))}).resolveClientEntry()`,
    ], { cwd: dir, encoding: 'utf8' });

    assert.strictEqual(result.status, 1);
    assert.match(result.stderr, /reinstall @omega\.js\/web \(npm install\) and retry/);
    assert.doesNotMatch(result.stderr, /MODULE_NOT_FOUND/);
  });
});
