/**
 * Unit tests for src/target-dependencies.js: the shared peer-dependency and
 * framework-freshness checks every framework's ensure-target / deploy-precheck
 * rides.
 *
 * The installer is the framework's own argument and records here, so no npm
 * install runs; the freshness check reads a real registry on a loopback port.
 */

const assert = require('node:assert/strict');
const { describe, test, mkTmp, captureConsole } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');

const { readProject, ensurePeerDependencies, updateManager } = require('../../../src/target-dependencies');
const { startRegistry } = require('@omega.js/devkit/test/loopback-registry');

function tmpTarget(manifest) {
  const dir = mkTmp('devkit-target-deps-');
  if (manifest) fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(manifest, null, 2));
  return dir;
}

function installer() {
  const calls = [];
  const configs = [];
  return { calls, configs, safeInstall: async (command, config) => { calls.push(command); configs.push(config); } };
}

// An install command as its words, so a case reads its flags in any order.
const words = (command) => command.split(/\s+/);

// Everything a call printed, through its injected sinks and the console alike.
async function printed(t, run) {
  const lines = captureConsole(t, ['log', 'warn', 'error']);
  await run((...parts) => lines.push(parts.join(' ')));
  return lines.join('\n');
}

describe('target-dependencies', () => {
  test('readProject: both dependency sections are always objects', () => {
    const dir = tmpTarget({ name: 'consumer' });
    const project = readProject(dir);

    assert.strictEqual(project.name, 'consumer');
    assert.deepStrictEqual(project.dependencies, {});
    assert.deepStrictEqual(project.devDependencies, {});

    // A target with no manifest at all reads as an empty project, never a throw.
    assert.deepStrictEqual(readProject(tmpTarget()), { dependencies: {}, devDependencies: {} });
  });

  test('ensurePeerDependencies: a satisfied target installs nothing', async () => {
    const dir = tmpTarget({ name: 'consumer', devDependencies: { gulp: '5.0.0' } });
    const { calls, safeInstall } = installer();
    const log = [];

    await ensurePeerDependencies({
      projectDir: dir,
      package: { peerDependencies: { gulp: '^5.0.0' } },
      log: (line) => log.push(line),
      dependencyMap: { gulp: 'dev' },
      safeInstall,
    });

    assert.deepStrictEqual(calls, [], 'a satisfied peer dep is never reinstalled — this runs on every verb');
    assert.match(log.join('\n'), /gulp is up to date/);
  });

  test('ensurePeerDependencies: the map decides --save-dev vs --save', async () => {
    const dir = tmpTarget({ name: 'consumer' });
    const { calls, safeInstall } = installer();

    await ensurePeerDependencies({
      projectDir: dir,
      package: { peerDependencies: { gulp: '^5.0.0', 'some-runtime-dep': '^2.0.0' } },
      log: () => {},
      dependencyMap: { gulp: 'dev' },
      safeInstall,
    });

    assert.deepStrictEqual(calls.map((command) => words(command).slice(0, 3)), [
      ['npm', 'install', 'gulp@5.0.0'],
      ['npm', 'install', 'some-runtime-dep@2.0.0'],
    ]);
    assert.ok(words(calls[0]).includes('--save-dev'), 'a dev-mapped peer saves as a devDependency');
    assert.ok(words(calls[1]).includes('--save'), 'an unmapped peer saves as a dependency');
    assert.ok(!words(calls[1]).includes('--save-dev'));
  });

  test('a peer one minor behind installs with --ignore-scripts; the framework update never does', async (t) => {
    const dir = tmpTarget({ name: 'consumer', dependencies: { gulp: '5.0.0' } });
    const { calls, configs, safeInstall } = installer();

    await ensurePeerDependencies({
      projectDir: dir,
      package: { peerDependencies: { gulp: '^5.1.0' } },
      log: () => {},
      dependencyMap: {},
      safeInstall,
    });

    assert.strictEqual(calls.length, 1, 'the minor gap aligns, from either section');
    assert.ok(words(calls[0]).includes('gulp@5.1.0'));
    assert.ok(words(calls[0]).includes('--ignore-scripts'), 'peer alignment runs no lifecycle scripts');
    // The install lands in the target, never in whatever folder the verb was typed from.
    assert.deepStrictEqual(configs.map((config) => config?.config?.cwd), [dir], 'every install runs in the target');

    // The framework's own update keeps its scripts: electron's postinstall fetches the binary.
    const framework = tmpTarget({ name: 'consumer', dependencies: { '@omega.js/desktop': '1.0.0' } });
    fs.mkdirSync(path.join(framework, 'node_modules', '@omega.js', 'desktop'), { recursive: true });
    fs.writeFileSync(path.join(framework, 'node_modules', '@omega.js', 'desktop', 'package.json'), JSON.stringify({ name: '@omega.js/desktop', version: '1.0.0' }));
    const update = installer();
    const registry = await startRegistry({ '@omega.js/desktop': { latest: '1.1.0', versions: ['1.0.0', '1.1.0'] } });
    t.after(() => registry.close());

    await updateManager({ projectDir: framework, package: { name: '@omega.js/desktop' }, log: () => {}, error: () => {}, safeInstall: update.safeInstall, env: registry.env });

    assert.strictEqual(update.calls.length, 1, 'a minor framework release installs');
    assert.ok(words(update.calls[0]).includes('@omega.js/desktop@1.1.0'));
    assert.ok(!words(update.calls[0]).includes('--ignore-scripts'));
  });

  test('a peer one MAJOR behind installs nothing and prints the by-hand install line', async (t) => {
    const dir = tmpTarget({ name: 'consumer', devDependencies: { gulp: '4.0.0', 'some-dep': '2.0.0' } });
    const { calls, safeInstall } = installer();

    const said = await printed(t, (sink) => ensurePeerDependencies({
      projectDir: dir,
      package: { peerDependencies: { gulp: '^5.0.0', 'some-dep': '^2.1.0' } },
      log: sink,
      warn: sink,
      error: sink,
      dependencyMap: { gulp: 'dev', 'some-dep': 'dev' },
      safeInstall,
    }));

    // A deploy never bumps a brand across a major on its own; the minor peer beside it still aligns.
    assert.deepStrictEqual(calls.filter((command) => words(command).some((word) => word.startsWith('gulp@'))), [], 'the major gap installs nothing');
    assert.strictEqual(calls.length, 1, 'the refusal is for that peer only');
    assert.ok(words(calls[0]).includes('some-dep@2.1.0'));
    assert.ok(said.includes('npm install gulp@5.0.0'));
  });

  test('a target declaring the peer as latest or file: aligns it; no version is not a 0.0.0 major gap', async (t) => {
    for (const declared of ['latest', 'file:../x']) {
      const dir = tmpTarget({ name: 'consumer', devDependencies: { gulp: declared } });
      const { calls, safeInstall } = installer();

      const said = await printed(t, (sink) => ensurePeerDependencies({
        projectDir: dir,
        package: { peerDependencies: { gulp: '^5.0.0' } },
        log: sink,
        warn: sink,
        error: sink,
        dependencyMap: { gulp: 'dev' },
        safeInstall,
      }));

      assert.strictEqual(calls.length, 1, `${declared}: refused instead of installed`);
      assert.ok(words(calls[0]).includes('gulp@5.0.0'), declared);
      assert.ok(words(calls[0]).includes('--ignore-scripts'), declared);
      assert.doesNotMatch(said, /major/i, `${declared}: a major-gap refusal was printed`);
    }
  });

  test('updateManager: a dry run installs nothing, and a line names the version a real one would install', async (t) => {
    const dir = tmpTarget({ name: 'consumer', devDependencies: { '@omega.js/desktop': '1.0.0' } });
    const { calls, safeInstall } = installer();
    const registry = await startRegistry({ '@omega.js/desktop': { latest: '1.1.0', versions: ['1.0.0', '1.1.0'] } });
    t.after(() => registry.close());

    const said = await printed(t, (sink) => updateManager({
      projectDir: dir, package: { name: '@omega.js/desktop' }, log: sink, error: sink, safeInstall, dryRun: true, env: registry.env,
    }));

    assert.deepStrictEqual(calls, []);
    assert.match(said, /would.*1\.1\.0/i);
  });

  test('updateManager: an uninstalled framework is a loud error, not a silent skip', async () => {
    const dir = tmpTarget({ name: 'consumer' });
    const { calls, safeInstall } = installer();

    await assert.rejects((() => updateManager({ projectDir: dir, package: { name: '@omega.js/desktop' }, log: () => {}, error: () => {}, safeInstall }))(), { message: /No installed version of @omega\.js\/desktop found/ });
    assert.deepStrictEqual(calls, [], 'nothing is installed on the way out');
  });
});
