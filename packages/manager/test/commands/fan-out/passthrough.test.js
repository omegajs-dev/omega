/**
 * The brand root's pass-through: a framework verb the manager keeps no command
 * for. A fan-out verb (`fanout: 'each'`) runs each target's own
 * `npm run <verb>`, custom targets included, the args after `--`; a
 * single-target command (`fanout: 'none'`) runs the picked target's framework
 * CLI with the argv as typed. A real fixture brand on disk; only
 * child_process.spawn is replaced (before run-command.js binds it), so nothing
 * real starts. The last block runs the real CLIs, for the paths they print.
 */
const { describe, test, mkTmp, writeLinkedTree, run, verbEnv, captureConsole, stubModule, escapeRegex } = require('@omega.js/devkit/test');
const assert = require('node:assert/strict');
const path = require('node:path');
const jetpack = require('fs-jetpack');
const { EventEmitter } = require('node:events');
const childProcess = require('node:child_process');

// A call that missed its `env` reaches no real `claude` or `gh`, and no real ~/.omega
require('../../lib/machine-floor.js');

const spawned = [];
childProcess.spawn = (command, args, options) => {
  spawned.push({ command, args, cwd: options.cwd, env: options.env });
  const child = new EventEmitter();
  process.nextTick(() => child.emit('close', 0));
  return child;
};

// The manager's own clean fan-out, stubbed before cli.js resolves it, so which
// door a clean spelling took is observable.
const cleanCommandCalls = [];
stubModule(require.resolve('../../../src/commands/clean.js'), async (options) => { cleanCommandCalls.push(options); });

const { parseArgv } = require('@omega.js/devkit/argv');
const { VERBS } = require('@omega.js/devkit/verbs');
const Main = require('../../../src/cli.js');
const { BOOLEAN_FLAGS } = require('../../../src/cli-run.js');
const { passThroughRow, runPassThrough } = require('../../../src/lib/verb-passthrough.js');

/**
 * A brand with two web targets (web, admin), a backend, a desktop and a custom
 * api, each framework target carrying the verb scripts its scaffold writes.
 * @returns {string} the brand root
 */
function stageBrand() {
  const root = mkTmp('mgr-passthrough-');
  jetpack.write(path.join(root, 'package.json'), JSON.stringify({ name: 'fixture-brand', private: true, workspaces: ['targets/*'] }));
  jetpack.write(path.join(root, 'config', 'omega.json5'), `{
  brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://fixture-brand.test' },
  targets: { web: { type: 'web' }, admin: { type: 'web' }, backend: { type: 'backend' }, desktop: { type: 'desktop' }, api: { type: 'custom' } },
}
`);
  const web = { translate: 'omega translate' };
  jetpack.write(path.join(root, 'targets', 'web', 'package.json'), JSON.stringify({ name: 'web', private: true, dependencies: { '@omega.js/web': '*' }, scripts: web }));
  jetpack.write(path.join(root, 'targets', 'admin', 'package.json'), JSON.stringify({ name: 'admin', private: true, dependencies: { '@omega.js/web': '*' }, scripts: web }));
  jetpack.write(path.join(root, 'targets', 'backend', 'package.json'), JSON.stringify({ name: 'backend', private: true, dependencies: { '@omega.js/backend': '*' } }));
  jetpack.write(path.join(root, 'targets', 'desktop', 'package.json'), JSON.stringify({ name: 'desktop', private: true, dependencies: { '@omega.js/desktop': '*' } }));
  jetpack.write(path.join(root, 'targets', 'api', 'package.json'), JSON.stringify({ name: 'api', private: true, scripts: { translate: 'echo api' } }));
  for (const pkg of ['@omega.js/web', '@omega.js/backend', '@omega.js/desktop']) {
    jetpack.write(path.join(root, 'node_modules', pkg, 'package.json'), JSON.stringify({ name: pkg, bin: { omega: './bin.js' } }));
    jetpack.write(path.join(root, 'node_modules', pkg, 'bin.js'), '#!/usr/bin/env node\n');
  }
  return root;
}

const binOf = (root, pkg) => path.join(root, 'node_modules', '@omega.js', pkg, 'bin.js');

/** Run fn from the brand root, the case <t>'s output captured and everything restored. */
async function atRoot(t, root, fn) {
  spawned.length = 0;
  const cwd0 = process.cwd();
  const lines = captureConsole(t, ['log', 'error']);
  process.chdir(root);
  try {
    const exitCode = await fn();
    return { lines: lines.join('\n'), exitCode };
  } finally {
    process.chdir(cwd0);
  }
}

describe('verb-passthrough', () => {
  test('translate --target=web at the brand root runs web\'s own `npm run translate`, the args after --', async (t) => {
    const root = stageBrand();
    const args = ['translate', '--target=web', '--lang', 'de', 'framework:'];
    t.mock.property(process, 'argv', [process.execPath, 'omega', ...args]);
    await atRoot(t, root, () => new Main().process(parseArgv(args, { booleans: BOOLEAN_FLAGS })));

    assert.strictEqual(spawned.length, 1);
    assert.strictEqual(spawned[0].command, 'npm');
    assert.deepStrictEqual(spawned[0].args, ['run', 'translate', '--', '--lang', 'de', 'framework:']);
    assert.strictEqual(spawned[0].cwd, path.join(root, 'targets', 'web'));
    assert.strictEqual(spawned[0].env.OMEGA_ROOT_DISPATCH, undefined, 'the child needs no marker inside the target');
  });

  test('translate with no picker runs every web target and every custom target, and no other framework', async (t) => {
    const root = stageBrand();
    await atRoot(t, root, () => runPassThrough('translate', ['translate']));

    assert.deepStrictEqual(spawned.map((call) => path.basename(call.cwd)).sort(), ['admin', 'api', 'web'], 'a fan-out verb is each target\'s own script, custom included');
    assert.ok(spawned.every((call) => call.command === 'npm' && call.args.join(' ') === 'run translate'));
  });

  test('a single-target command passes through to the framework CLI with the alias as typed, never an npm script', async (t) => {
    const root = stageBrand();
    await atRoot(t, root, () => runPassThrough('firestore:set', ['firestore:set', '--target=backend', 'users/abc', '{"a":1}']));

    assert.strictEqual(spawned.length, 1);
    assert.strictEqual(spawned[0].command, process.execPath);
    assert.deepStrictEqual(spawned[0].args, [binOf(root, 'backend'), 'firestore:set', 'users/abc', '{"a":1}']);
    assert.strictEqual(spawned[0].cwd, path.join(root, 'targets', 'backend'));
  });

  test('a file path typed at the brand root reaches a single-target command spelled from the target\'s folder, and a page URL as typed', async (t) => {
    const root = stageBrand();
    const typed = [
      ['web', ['customize', 'targets/web/src/_includes/core/head.html'], ['customize', 'src/_includes/core/head.html']],
      ['web', ['customize', '/pricing'], ['customize', '/pricing']],
      ['desktop', ['launch', 'targets/desktop/release/Acme.app'], ['launch', 'release/Acme.app']],
      ['desktop', ['sign-windows', '--in=targets/desktop/release', '--out=signed'], ['sign-windows', '--in=release', '--out=../../signed']],
      ['desktop', ['finalize-release', '--signed-dir=targets/desktop/release/signed'], ['finalize-release', '--signed-dir=release/signed']],
    ];

    for (const [target, [verb, ...rest], handed] of typed) {
      await atRoot(t, root, () => runPassThrough(verb, [verb, `--target=${target}`, ...rest]));
      assert.deepStrictEqual(spawned.map((call) => [call.cwd, ...call.args]), [[path.join(root, 'targets', target), binOf(root, target), ...handed]]);
    }
  });

  test('a single-target command on a custom target steps aside loudly, and nothing fails', async (t) => {
    const root = stageBrand();
    const { lines, exitCode } = await atRoot(t, root, () => runPassThrough('emulators', ['emulators', '--target=api']));

    assert.strictEqual(spawned.length, 0);
    assert.match(lines, /emulators is a @omega\.js\/backend command; api is custom/);
    assert.strictEqual(exitCode, undefined);
  });

  test('launch with no picker refuses, naming the desktop targets; with one it runs there', async (t) => {
    const root = stageBrand();
    await atRoot(t, root, () => assert.rejects(runPassThrough('launch', ['launch']), (error) => {
      assert.strictEqual(error.refusal, true);
      assert.match(error.message, /"launch" runs on one target: npx omega launch --target=<name>, the name one of desktop\. Nothing ran\./);
      return true;
    }));
    assert.strictEqual(spawned.length, 0);

    await atRoot(t, root, () => runPassThrough('launch', ['launch', '--target', 'desktop']));
    assert.deepStrictEqual(spawned.map((call) => call.args), [[binOf(root, 'desktop'), 'launch']]);
  });

  test('--dry-run on a fan-out verb reaches the walk: a brand-owned script plans, the framework\'s own hears the flag', async (t) => {
    const root = stageBrand();
    const { lines } = await atRoot(t, root, () => runPassThrough('translate', ['translate', '--dry-run']));

    assert.deepStrictEqual(spawned.map((call) => path.basename(call.cwd)).sort(), ['admin', 'web'], 'only the framework scripts ran');
    assert.ok(spawned.every((call) => call.args.join(' ') === 'run translate -- --dry-run'));
    assert.match(lines, /api: dry run .*would run npm run translate in targets\/api/, 'the custom target stopped at its plan');
  });

  test('--dry-run on a single-target command prints the plan and spawns nothing', async (t) => {
    const root = stageBrand();
    const { lines, exitCode } = await atRoot(t, root, () => runPassThrough('firestore:set', ['firestore:set', '--target=backend', 'users/abc', '--dry-run']));

    assert.strictEqual(spawned.length, 0);
    assert.match(lines, /would run @omega\.js\/backend firestore:set users\/abc --dry-run in targets\/backend/);
    assert.strictEqual(exitCode, undefined);
  });

  test('audit --target=backend refuses by name: the backend does not own audit', async (t) => {
    const root = stageBrand();
    await atRoot(t, root, () => assert.rejects(runPassThrough('audit', ['audit', '--target=backend']), (error) => {
      assert.strictEqual(error.refusal, true);
      assert.match(error.message, /"audit" is @omega\.js\/web's verb, and backend \(@omega\.js\/backend\) cannot run it\. Nothing ran\./);
      return true;
    }));
    assert.strictEqual(spawned.length, 0);
  });

  test('the manager\'s ALIASES are the registry\'s, and clean:npm stays the backend\'s pass-through, never the clean fan-out', async (t) => {
    const aliases = Main.config.aliases;
    const registryAliases = (row) => row.aliases.filter((alias) => !(row.passThrough || []).includes(alias));
    for (const row of VERBS.filter((entry) => entry.owners.includes('@omega.js/manager'))) {
      assert.deepStrictEqual(aliases[row.name] || [], registryAliases(row), `${row.name}'s aliases are its registry row's`);
    }
    for (const [verb, list] of Object.entries(aliases)) {
      const row = VERBS.find((entry) => entry.name === verb);
      assert.ok(row, `ALIASES carries "${verb}", which has no registry row`);
      assert.deepStrictEqual(list, registryAliases(row), `${verb}'s aliases are its registry row's`);
    }

    const root = stageBrand();
    jetpack.write(path.join(root, 'targets', 'backend', 'package.json'), JSON.stringify({ name: 'backend', private: true, dependencies: { '@omega.js/backend': '*' }, scripts: { clean: 'omega clean' } }));
    cleanCommandCalls.length = 0;
    const args = ['clean:npm', '--target=backend'];
    t.mock.property(process, 'argv', [process.execPath, 'omega', ...args]);
    await atRoot(t, root, () => new Main().process(parseArgv(args, { booleans: BOOLEAN_FLAGS })));

    assert.strictEqual(cleanCommandCalls.length, 0, 'clean:npm never reaches the manager\'s clean fan-out');
    assert.deepStrictEqual(spawned.map((call) => [path.basename(call.cwd), call.command, ...call.args]), [['backend', 'npm', 'run', 'clean']]);
  });

  test('a verb no row knows gets the manager\'s unknown-verb answer', async (t) => {
    const root = stageBrand();
    assert.strictEqual(passThroughRow('notaverb'), null);
    assert.strictEqual(passThroughRow('dev'), null, 'a root row is the manager\'s own command, never passed through');

    const { lines, exitCode } = await atRoot(t, root, () => new Main().process(parseArgv(['notaverb'], { booleans: BOOLEAN_FLAGS })));
    assert.match(lines, /Unknown command "notaverb"\. Available: /);
    assert.strictEqual(exitCode, 1);
    assert.strictEqual(spawned.length, 0);
  });
});

describe('the paths customize prints are pasteable where it was typed', () => {
  const WEB_PACKAGE = path.resolve(__dirname, '..', '..', '..', '..', 'web');
  const MANAGER_CLI = path.resolve(__dirname, '..', '..', '..', 'src', 'cli-run.js');
  const WEB_CLI = path.join(WEB_PACKAGE, 'dist', 'cli-run.js');

  /** A brand of one web target with the real web framework installed. */
  const webBrand = () => writeLinkedTree({
    'config/omega.json5': "{ brand: { id: 'fixture', name: 'Fixture', url: 'https://fixture.example.com' }, targets: { web: { type: 'web' } } }",
    'package.json': JSON.stringify({ name: 'fixture-brand', private: true, workspaces: ['targets/*'] }),
    'targets/web/package.json': JSON.stringify({ name: 'web', private: true, dependencies: { '@omega.js/web': '*' } }),
    'targets/web/src/pages/.keep': '',
  }, 'mgr-customize-', { '@omega.js/web': WEB_PACKAGE });

  // Where it is typed, the CLI that answers there with its picker, and what stands before each of the target's paths.
  for (const [where, folder, command, prefix] of [
    ['at the brand root', '.', [MANAGER_CLI, 'customize', '--target=web'], 'targets/web/'],
    ['inside the target', 'targets/web', [WEB_CLI, 'customize'], ''],
  ]) {
    test(`${where}, a --list row, the refusal's hint and the written line all start at that folder`, () => {
      const brand = webBrand();
      const cwd = path.join(brand, folder);
      const file = `${prefix}src/_includes/core/head.html`;
      const customize = (arg) => run(process.execPath, [...command, arg], { cwd, env: verbEnv({ NO_COLOR: '1', OMEGA_SKIP_FRESHNESS: '1' }) });

      const listed = customize('--list');
      const rows = [...listed.output.matchAll(/ {2,}(\S+) +from (?:framework|theme:)/g)].map((found) => found[1]).filter((row) => !row.startsWith('/'));
      assert.ok(rows.includes(file), listed.output);
      assert.deepStrictEqual(rows.filter((row) => !row.startsWith(`${prefix}src/`)), []);

      const refused = customize(`${prefix}_includes/core/head.html`);
      assert.strictEqual(refused.status, 1, refused.output);
      assert.ok(refused.output.includes(`"${prefix}_includes/core/head.html"`) && refused.output.includes(`Did you mean "${file}"?`), refused.output);
      assert.strictEqual(jetpack.exists(path.join(cwd, file)), false, 'a refusal writes nothing');

      const written = customize(file);
      assert.strictEqual(written.status, 0, written.output);
      assert.match(written.output, new RegExp(`Materialized ${escapeRegex(file)}(?![\\w/.-])`));
      assert.strictEqual(jetpack.exists(path.join(brand, 'targets', 'web', 'src', '_includes', 'core', 'head.html')), 'file');
    });
  }
});
