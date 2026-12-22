/**
 * node-pins: the one writer of the two root files that hold a project's Node
 * version, `.nvmrc` for a version manager and `devEngines.runtime` in
 * `package.json` for npm, both from `node.toolchain` in the config. Real files,
 * and the real npm, which is what refuses a wrong Node.
 */
const assert = require('node:assert/strict');
const { describe, test, writeTree, run, describeRun, verbEnv } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');

const { ensureNodePins, ensureStandaloneNodePins } = require('../../src/node-pins.js');
const { formatJson } = require('../../src/write-json.js');

// npm reads `devEngines` from this release on
const NPM_FLOOR = [10, 9];

/** A project root's config, with the toolchain it names, or none. */
const config = (toolchain) => `{
  brand: { id: 'mini', name: 'MiniCo', url: 'https://mini.test' },
  ${toolchain ? `node: { toolchain: ${toolchain} },` : ''}
}
`;

/** A project root, and an env whose machine home is the case's own. */
function projectFixture({ toolchain, pkg, files = {} }) {
  const root = writeTree({
    'config/omega.json5': config(toolchain),
    'package.json': formatJson(pkg),
    ...files,
  }, 'omega-node-pins-');
  return { root, env: verbEnv({ npm_config_cache: path.join(root, '.npm-cache') }) };
}

const read = (root, file) => fs.readFileSync(path.join(root, file), 'utf8');
const manifest = (root) => JSON.parse(read(root, 'package.json'));

describe('node-pins', () => {
  test('a root with neither file value gets both, and a second run changes nothing', () => {
    const pkg = { name: 'mini', private: true, scripts: { start: 'omega dev' } };
    const { root, env } = projectFixture({ pkg });

    assert.deepStrictEqual(ensureNodePins(root, { env }).sort(), ['.nvmrc', 'package.json']);
    assert.strictEqual(read(root, '.nvmrc').trim(), 'v24');
    assert.deepStrictEqual(manifest(root), { ...pkg, devEngines: { runtime: { name: 'node', version: '^24' } } });

    const settled = [read(root, '.nvmrc'), read(root, 'package.json')];
    assert.deepStrictEqual(ensureNodePins(root, { env }), []);
    assert.deepStrictEqual([read(root, '.nvmrc'), read(root, 'package.json')], settled);
  });

  test('a config naming another toolchain moves both files to it and keeps every other key', () => {
    const pkg = {
      name: 'mini',
      private: true,
      workspaces: ['targets/*'],
      devEngines: { packageManager: { name: 'npm', version: '>=10' }, runtime: { name: 'node', version: '^24' } },
    };
    const { root, env } = projectFixture({ toolchain: 26, pkg, files: { '.nvmrc': 'v24\n' } });

    assert.deepStrictEqual(ensureNodePins(root, { env }).sort(), ['.nvmrc', 'package.json']);
    assert.strictEqual(read(root, '.nvmrc').trim(), 'v26');
    assert.deepStrictEqual(manifest(root), {
      ...pkg,
      devEngines: { packageManager: { name: 'npm', version: '>=10' }, runtime: { name: 'node', version: '^26' } },
    });
  });

  test('a project used alone takes the toolchain its own target entry names', () => {
    const { root, env } = projectFixture({
      pkg: { name: 'mini', private: true },
      files: { 'config/omega.json5': `{
  brand: { id: 'mini', name: 'MiniCo', url: 'https://mini.test' },
  targets: { web: { type: 'web', node: { toolchain: 26 } } },
}
` },
    });

    ensureNodePins(root, { type: 'web', env });

    assert.strictEqual(read(root, '.nvmrc').trim(), 'v26');
    assert.strictEqual(manifest(root).devEngines.runtime.version, '^26');
  });

  test('a file the run already reported is named once, and is still pinned', () => {
    const { root, env } = projectFixture({ pkg: { name: 'mini', private: true } });
    const changed = ['package.json (scripts + license)'];

    ensureStandaloneNodePins(root, { type: 'web', changed, env });

    assert.deepStrictEqual(changed, ['package.json (scripts + license)', '.nvmrc']);
    assert.strictEqual(manifest(root).devEngines.runtime.version, '^24');
  });

  test('a dry run names both files and writes neither', () => {
    const { root, env } = projectFixture({ pkg: { name: 'mini', private: true } });
    const before = read(root, 'package.json');

    assert.deepStrictEqual(ensureNodePins(root, { env, dryRun: true }).sort(), ['.nvmrc', 'package.json']);
    assert.strictEqual(fs.existsSync(path.join(root, '.nvmrc')), false);
    assert.strictEqual(read(root, 'package.json'), before);
  });

  test('real npm: a script is refused under a Node the project is not pinned to, and runs under the one it is', (t) => {
    const running = Number(process.versions.node.split('.')[0]);
    const { root, env } = projectFixture({
      toolchain: running === 24 ? 22 : 24,
      pkg: { name: 'mini', private: true, scripts: { answer: 'node -p 40+2' } },
    });
    // The Node running this file leads the PATH, so npm starts on it and not on another install's
    const npm = (...args) => run('npm', args, {
      cwd: root,
      env: { ...env, PATH: [path.dirname(process.execPath), env.PATH].join(path.delimiter), npm_config_update_notifier: 'false' },
    });

    // Asked outside a pin, since a pinned project may refuse the question too
    const version = npm('--version').stdout.trim();
    const [major, minor] = version.split('.').map(Number);
    if (major < NPM_FLOOR[0] || (major === NPM_FLOOR[0] && minor < NPM_FLOOR[1])) {
      return t.skip(`npm ${version} reads no devEngines: it takes ${NPM_FLOOR.join('.')} or newer`);
    }

    ensureNodePins(root, { env });
    const refused = npm('run', '--offline', 'answer');
    assert.notStrictEqual(refused.status, 0, `npm ran the script under Node ${running}: ${describeRun(refused)}`);
    assert.match(refused.stderr, /devEngines/);
    assert.doesNotMatch(refused.stdout, /^42$/m);

    fs.writeFileSync(path.join(root, 'config', 'omega.json5'), config(running));
    ensureNodePins(root, { env });
    const ran = npm('run', '--offline', 'answer');
    assert.strictEqual(ran.status, 0, describeRun(ran));
    assert.match(ran.stdout, /^42$/m);
  });
});
