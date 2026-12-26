/**
 * Brand-root `omega bump`: ONE verb writes the root's version and every target's.
 *
 * What these tests hold it to:
 *   - a bare run REPORTS the brand's version and writes nothing;
 *   - `patch` moves the root, every target and the brand lock, at exact numbers;
 *   - an unknown token is refused naming the three kinds, writing nothing;
 *   - `--dry-run` names each file it would write and writes none;
 *   - outside a brand the verb refuses rather than bumping the nearest manifest.
 *
 * Real files on disk, run through the real command: nothing is stubbed.
 */
const assert = require('node:assert/strict');
const { describe, test, mkTmp, captureConsole, ownEnv } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');
const { parseArgv } = require('@omega.js/devkit/argv');
const { dryRunLine } = require('@omega.js/devkit/dry-run');
const { writeJson } = require('@omega.js/devkit/write-json');

const bumpCommand = require('../../src/commands/bump.js');

/** A brand with two targets and the lock npm writes beside them. */
function stageBrand({ version = '0.1.0' } = {}) {
  const scratch = mkTmp('mgr-bump-');
  const brand = path.join(scratch, 'brand');

  fs.mkdirSync(path.join(brand, 'config'), { recursive: true });
  fs.writeFileSync(path.join(brand, 'config', 'omega.json5'), `{
  brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://fixture-brand.test' },
  targets: { web: { type: 'web' }, desktop: { type: 'desktop' } },
}
`);

  writeJson(path.join(brand, 'package.json'), { name: 'fixture-brand', version, private: true, workspaces: ['targets/*'] });
  writeJson(path.join(brand, 'targets', 'web', 'package.json'), { name: 'fixture-web', version, private: true });
  writeJson(path.join(brand, 'targets', 'desktop', 'package.json'), { name: 'fixture-desktop', version, private: true });
  writeJson(path.join(brand, 'package-lock.json'), {
    name: 'fixture-brand',
    lockfileVersion: 3,
    packages: {
      '': { name: 'fixture-brand', workspaces: ['targets/*'] },
      'targets/web': { name: 'fixture-web', version },
      'targets/desktop': { name: 'fixture-desktop', version },
    },
  });

  return brand;
}

function read(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

/** Every version in the tree: root, each target, each lock entry. */
function versions(brand) {
  const lock = read(path.join(brand, 'package-lock.json'));
  return {
    root: read(path.join(brand, 'package.json')).version,
    web: read(path.join(brand, 'targets', 'web', 'package.json')).version,
    desktop: read(path.join(brand, 'targets', 'desktop', 'package.json')).version,
    lockWeb: lock.packages['targets/web'].version,
    lockDesktop: lock.packages['targets/desktop'].version,
  };
}

/**
 * Run the command from `cwd` on a machine of its own, with the case <t>'s console captured and cwd restored;
 * `code` is the exit code it returns, `machine` each file it wrote in the machine's omega folder.
 */
async function runBump(t, cwd, ...tokens) {
  const cwd0 = process.cwd();
  const lines = captureConsole(t, ['log', 'error']);
  const home = mkTmp('mgr-bump-home-');
  process.chdir(cwd);

  try {
    const code = await bumpCommand({ ...parseArgv(['bump', ...tokens]), env: ownEnv({ OMEGA_HOME: home }) });
    return { text: lines.join('\n'), code, machine: fs.readdirSync(home) };
  } finally {
    process.chdir(cwd0);
  }
}

describe('bump-command', () => {
  test('a bare run prints the brand and its version, and writes nothing', async (t) => {
    const brand = stageBrand();
    const before = fs.readFileSync(path.join(brand, 'package.json'), 'utf8');

    const { text, code, machine } = await runBump(t, brand);

    assert.strictEqual(text.trim(), 'fixture-brand v0.1.0', 'the brand id and the one version, nothing else');
    assert.strictEqual(code, undefined, 'a report exits clean');
    assert.strictEqual(fs.readFileSync(path.join(brand, 'package.json'), 'utf8'), before, 'a bare run is a read');
    assert.deepStrictEqual(machine, [], 'on the machine too');
  });

  test('`patch` moves the root AND every target AND the lock, together', async (t) => {
    const brand = stageBrand();

    const { text, code } = await runBump(t, brand, 'patch');

    assert.deepStrictEqual(versions(brand), {
      root: '0.1.1', web: '0.1.1', desktop: '0.1.1', lockWeb: '0.1.1', lockDesktop: '0.1.1',
    }, 'the root is the master and every target followed it');
    assert.strictEqual(code, undefined);

    assert.match(text, /0\.1\.0 -> 0\.1\.1/, 'the summary names both numbers');
    assert.match(text, /targets[\\/]desktop[\\/]package\.json 0\.1\.0 -> 0\.1\.1/, 'one line per file written');
    assert.match(text, /chore\(release\)/, 'and says the commit is still the ship flow\'s');

    // It is a VERSION verb, not a release verb: nothing is committed or tagged.
    assert.strictEqual(fs.existsSync(path.join(brand, '.git')), false);
  });

  test('minor and major are the other two kinds, and an unknown token is refused naming all three', async (t) => {
    const brand = stageBrand();

    await runBump(t, brand, 'minor');
    assert.strictEqual(versions(brand).root, '0.2.0');

    await runBump(t, brand, 'major');
    assert.strictEqual(versions(brand).desktop, '1.0.0', 'every target followed the major too');

    const { text, code } = await runBump(t, brand, 'v2');
    assert.match(text, /Unknown bump "v2"/);
    assert.match(text, /patch, minor, major/, 'the error names what the verb does take');
    assert.strictEqual(code, 1);
    assert.strictEqual(versions(brand).root, '1.0.0', 'a refused token writes nothing');
  });

  test('`patch --dry-run` names every file and both numbers in the one dry-run wording, and writes none', async (t) => {
    const brand = stageBrand();
    const files = ['package.json', 'targets/desktop/package.json', 'targets/web/package.json', 'package-lock.json'];
    const held = () => files.map((file) => fs.readFileSync(path.join(brand, file), 'utf8'));
    const before = held();

    const { text, code, machine } = await runBump(t, brand, 'patch', '--dry-run');

    assert.deepStrictEqual(held(), before);
    assert.deepStrictEqual(machine, [], 'the machine\'s brand list among them');
    assert.strictEqual(code, undefined);
    for (const file of files) {
      assert.ok(text.includes(dryRunLine(`write ${path.normalize(file)} 0.1.0 -> 0.1.1`)), `${file} in:\n${text}`);
    }
    assert.ok(text.includes(dryRunLine('move fixture-brand 0.1.0 -> 0.1.1')), text);
    assert.doesNotMatch(text, /✓/, 'nothing is said to be done');
  });

  test('outside a brand it refuses: there is no nearest manifest to bump instead', async (t) => {
    const loose = mkTmp('mgr-bump-loose-');
    fs.writeFileSync(path.join(loose, 'package.json'), '{"name":"standalone","version":"1.2.3"}\n');

    const { text, code } = await runBump(t, loose, 'patch');

    assert.match(text, /Not inside a brand monorepo/);
    assert.match(text, /omega bump` at the brand root/, 'the error names where the verb belongs');
    assert.strictEqual(code, 1);
    assert.strictEqual(read(path.join(loose, 'package.json')).version, '1.2.3', 'the standalone manifest is untouched');
  });
});
