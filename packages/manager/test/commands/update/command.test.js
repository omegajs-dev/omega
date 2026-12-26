/**
 * Brand-root `omega update` fan-out — real execution over a staged fixture
 * brand (commands/deploy.test.js pattern): fake framework packages whose
 * `omega` bins record every invocation, so fan-out, flag forwarding,
 * filtering, and the independent-targets failure model (no bail — unlike
 * deploy) are asserted from what actually got spawned.
 */
const { describe, test, mock, mkTmp, applyEnv, captureConsole } = require('@omega.js/devkit/test');
const { stripVTControlCharacters } = require('node:util');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const jetpack = require('fs-jetpack');

// A call that missed its `env` reaches no real `claude` or `gh`, and no real ~/.omega
require('../../lib/machine-floor.js');

const devkitUpdate = require('@omega.js/devkit/update');
const { startRegistry, NO_REGISTRY } = require('@omega.js/devkit/test/loopback-registry');
const { recordTools, INSTALL_TOOLS } = require('@omega.js/devkit/test/recorded-tools');
const { VERBS } = require('@omega.js/devkit/verbs');
const updateCommand = require('../../../src/commands/update.js');

// The root's leg asks npm what it holds and a registry what is out: once for this file's whole
// process, stand-ins and none
applyEnv({ PATH: recordTools(INSTALL_TOOLS).env.PATH, ...NO_REGISTRY });

// ─── Fixture staging (commands/deploy.test.js pattern) ───────────────────────

/**
 * Fake framework bin: appends { name, cwd, argv } to <brand>/calls.log and
 * exits 1 when <brand>/FAIL-<name> exists.
 */
function fakeBinSource(name) {
  return `#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const brandRoot = path.resolve(__dirname, '..', '..', '..');
fs.appendFileSync(path.join(brandRoot, 'calls.log'), JSON.stringify({
  name: ${JSON.stringify(name)},
  cwd: process.cwd(),
  argv: process.argv.slice(2),
}) + '\\n');
if (fs.existsSync(path.join(brandRoot, 'FAIL-' + ${JSON.stringify(name)}))) process.exit(1);
`;
}

/** Stage a brand monorepo with a web target + backend target and fake framework bins. */
function stageBrand() {
  const scratch = mkTmp('mgr-update-cmd-');
  const brand = path.join(scratch, 'brand');

  jetpack.write(path.join(brand, 'package.json'), JSON.stringify({
    name: 'fixture-brand', private: true, workspaces: ['targets/*'],
  }));
  jetpack.write(path.join(brand, 'config', 'omega.json5'), `{
  brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://fixture-brand.test' },
  targets: { web: { type: 'web' }, backend: { type: 'backend' } },
}
`);

  jetpack.write(path.join(brand, 'targets', 'web', 'package.json'), JSON.stringify({
    name: 'web', private: true, devDependencies: { '@omega.js/web': '*' },
  }));

  jetpack.write(path.join(brand, 'targets', 'backend', 'package.json'), JSON.stringify({
    name: 'backend', private: true, dependencies: { '@omega.js/backend': '*' },
  }));

  for (const [pkg, short] of [['@omega.js/web', 'web'], ['@omega.js/backend', 'backend']]) {
    const pkgDir = path.join(brand, 'node_modules', pkg);
    jetpack.write(path.join(pkgDir, 'package.json'), JSON.stringify({
      name: pkg, bin: { omega: './bin.js' },
    }));
    jetpack.write(path.join(pkgDir, 'bin.js'), fakeBinSource(short));
  }

  return { scratch, brand };
}

function readCalls(brand) {
  const logPath = path.join(brand, 'calls.log');
  if (!fs.existsSync(logPath)) return [];
  return fs.readFileSync(logPath, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

/** Run the command from `cwd` with parsed options, restoring cwd; answers the exit code the command returns. */
async function runUpdateCommand(cwd, options = {}) {
  const cwd0 = process.cwd();
  const restoreTee = require('@omega.js/devkit/attach-log-file').mark();
  process.chdir(cwd);
  try {
    return await updateCommand({ _: ['update'], ...options });
  } finally {
    // The verb tees to <brandRoot>/logs/<verb>.log — release the writers
    // so the next case starts from an unpatched stdout.
    restoreTee();
    process.chdir(cwd0);
  }
}

// ─── The brand root rides the fan-out for its own pin ────────────────

/** A publish time <daysAgo> whole days before this run. */
const day = (daysAgo) => new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000).toISOString();

/**
 * Run the command on the brand with npm set to a registry on this machine that holds
 * the manager as `held`. The report is devkit's own, read over HTTP; the install is
 * recorded, since a real one takes minutes and the network, and npm is said to hold no
 * release, so the machine's own settings are never asked for.
 *
 * @returns {Promise<{ commands: string[], asked: string[] }>} What npm would have run, and the registry's requests
 */
async function runRegistryUpdate(t, brand, options = {}, held = { latest: '0.5.0', versions: ['0.4.0', '0.5.0'], time: { '0.5.0': day(30), '0.4.0': day(60) } }) {
  const registry = await startRegistry({ '@omega.js/manager': held });
  t.after(registry.close);

  const real = devkitUpdate.runUpdate;
  const commands = [];
  const stub = mock.method(devkitUpdate, 'runUpdate', (given) => real({
    ...given, route: 'npm', hold: { before: null, exempt: [] }, execFn: (command) => commands.push(command),
  }));

  try {
    await runUpdateCommand(brand, { ...options, env: registry.env });
    return { commands, asked: registry.requests };
  } finally {
    stub.mock.restore();
  }
}

// ─── The by-hand steps the manager move crossed ─────────────────────────────

// The days the register's entries carry, and the pins' publish times beside them
const [NEWEST, OLDER, NOT_DUE] = [20, 21, 31].map((daysAgo) => day(daysAgo).slice(0, 10));

const REGISTER = `# Breaking changes

## ${NEWEST}: the update quarantine exempts the family ([#1046](https://github.com/omegajs-dev/omega/issues/1046))

Nothing to do.

## ${OLDER}: the backend and the router have exports maps ([#1009](https://github.com/omegajs-dev/omega/issues/1009))

Load \`emulator\` from \`@omega.js/backend/test\`.

## ${NOT_DUE}: an older shape

An older step.

## ultimate-jekyll-manager → @omega.js/web

The legacy section.
`;

// Two versions published a day apart, the old one on the OLDER entry's day
const MANAGER_HELD = {
  latest: '0.55.0',
  versions: ['0.54.1', '0.55.0'],
  time: { '0.54.1': day(21), '0.55.0': day(20) },
};

/** The staged brand with its root pinned to `pin` and the installed manager carrying `register`. */
function stageManagerBrand({ pin = '0.54.1', register = REGISTER } = {}) {
  const { brand } = stageBrand();
  jetpack.write(path.join(brand, 'package.json'), JSON.stringify({
    name: 'fixture-brand', private: true, workspaces: ['targets/*'],
    devDependencies: { '@omega.js/manager': pin },
  }));
  const manager = path.join(brand, 'node_modules', '@omega.js', 'manager');
  jetpack.write(path.join(manager, 'package.json'), JSON.stringify({ name: '@omega.js/manager', version: pin }));
  const file = path.join(manager, 'docs', 'shared', 'breaking-changes.md');
  jetpack.write(file, register);
  return { brand, file };
}

/** Every console line the case <t> prints while `fn` runs, ANSI stripped. */
async function captureLines(t, fn) {
  const lines = captureConsole(t, ['log', 'info', 'warn', 'error']);
  await fn();
  return stripVTControlCharacters(lines.join('\n')).split('\n');
}

/** The lines printed after the "Update summary" heading. */
function afterSummary(lines) {
  const start = lines.findIndex((line) => line.includes('Update summary'));
  assert.ok(start >= 0, `the run prints its summary:\n${lines.join('\n')}`);
  return lines.slice(start + 1);
}

describe('update-command', () => {
  // ─── Execution over the staged brand ─────────────────────────────────────────
  test('bare run fans out to every target, each spawned `update` in its own cwd', async () => {
    const { brand } = stageBrand();
    const code = await runUpdateCommand(brand);

    const calls = readCalls(brand);
    assert.strictEqual(calls.length, 2);
    assert.deepStrictEqual(calls.map((c) => c.name).sort(), ['backend', 'web']);
    for (const call of calls) {
      assert.deepStrictEqual(call.argv, ['update'], 'bare per-target: only the update command, no flags');
    }
    const byName = Object.fromEntries(calls.map((c) => [c.name, c]));
    assert.strictEqual(byName.backend.cwd, path.join(brand, 'targets', 'backend'));
    assert.strictEqual(byName.web.cwd, path.join(brand, 'targets', 'web'));
    assert.strictEqual(code, undefined, 'all targets green → no error exit code');
  });

  test('flags forward verbatim (--dry-run, --major, --force-fresh); --target= is consumed here', async () => {
    const { brand } = stageBrand();
    await runUpdateCommand(brand, { 'dry-run': true, dryRun: true, major: true, 'force-fresh': true, forceFresh: true });

    const calls = readCalls(brand);
    assert.strictEqual(calls.length, 2);
    for (const call of calls) {
      assert.deepStrictEqual(call.argv, ['update', '--dry-run', '--major', '--force-fresh'], 'the camelCase twin never forwards twice');
    }

    fs.rmSync(path.join(brand, 'calls.log'));
    await runUpdateCommand(brand, { target: 'web' });
    assert.deepStrictEqual(readCalls(brand).map((c) => c.name), ['web'], '--target= picks and never forwards');
  });

  // --target= is the one picker: another is never ignored, never aliased
  test('--only and --except are REFUSED, naming --target=; zero spawns', async () => {
    const { brand } = stageBrand();

    await assert.rejects((() => runUpdateCommand(brand, { only: 'web' }))(), (error) => {
        assert.strictEqual(error.refusal, true, 'a refusal prints its message alone (no stack)');
        assert.match(error.message, /--only is retired: pick targets with --target=/);
        return true;
      });
    await assert.rejects((() => runUpdateCommand(brand, { except: 'backend' }))(), { message: /--except is retired/ });

    assert.deepStrictEqual(readCalls(brand), []);
  });

  test('a --target= token matching nothing STOPS the run, never a matched subset', async () => {
    const { brand } = stageBrand();

    await assert.rejects((() => runUpdateCommand(brand, { target: 'hosting' }))(), (error) => {
        assert.strictEqual(error.refusal, true);
        assert.match(error.message, /Unknown --target token "hosting"/);
        return true;
      });

    // A typo beside a real target never checks the matched half
    await assert.rejects((() => runUpdateCommand(brand, { target: 'web,hosting' }))(), { message: /Unknown --target token "hosting"/ });

    assert.deepStrictEqual(readCalls(brand), []);
  });

  test('targets are INDEPENDENT: a failing target never blocks the rest, still exit 1', async () => {
    const { brand } = stageBrand();
    fs.writeFileSync(path.join(brand, 'FAIL-backend'), '');
    const code = await runUpdateCommand(brand);

    const calls = readCalls(brand);
    assert.deepStrictEqual(calls.map((c) => c.name).sort(), ['backend', 'web'], 'web still checked after the backend failure');
    assert.strictEqual(code, 1);
  });

  test('outside any brand: errors with exit 1', async () => {
    const scratch = mkTmp('mgr-update-cmd-nobrand-');
    const code = await runUpdateCommand(scratch);
    assert.strictEqual(code, 1);
  });

  test('cli routes `update` through ALIASES to the command file', () => {
    const Main = require('../../../src/cli.js');
    assert.ok(Object.prototype.hasOwnProperty.call(Main.config.aliases, 'update'));
    const registryAliases = VERBS.find((verb) => verb.name === 'update').aliases;
    assert.deepStrictEqual(Main.config.aliases.update, registryAliases, 'the aliases are the registry row\'s');
    assert.strictEqual(registryAliases.some((alias) => alias === 'outdated' || alias === 'out'), false, 'the report-era outdated/out aliases are gone');
    assert.ok(fs.existsSync(path.join(Main.config.commandsDir, 'update.js')));
  });

  test('the brand ROOT rides the fan-out for @omega.js/manager, applied with --save-exact', async (t) => {
    const { brand } = stageBrand();
    jetpack.write(path.join(brand, 'package.json'), JSON.stringify({
      name: 'fixture-brand', private: true, workspaces: ['targets/*'],
      devDependencies: { '@omega.js/manager': '0.4.0', 'some-brand-tool': '^1.0.0' },
    }));

    const { commands, asked } = await runRegistryUpdate(t, brand);

    assert.deepStrictEqual(commands, ['npm install @omega.js/manager@0.5.0 --save-dev --save-exact'], 'the root pin moves with the family, exactly, and nothing else at the root is touched');
    assert.deepStrictEqual(asked.map(decodeURIComponent), ['/@omega.js/manager'], 'the registry npm is set to was asked for that one package');

    // The targets still fan out exactly as before
    assert.deepStrictEqual(readCalls(brand).map((c) => c.name).sort(), ['backend', 'web']);
  });

  test('--dry-run at the brand root installs nothing for the root pin, and forwards to every target', async (t) => {
    const { brand } = stageBrand();
    jetpack.write(path.join(brand, 'package.json'), JSON.stringify({
      name: 'fixture-brand', private: true, workspaces: ['targets/*'],
      devDependencies: { '@omega.js/manager': '0.4.0' },
    }));

    const { commands } = await runRegistryUpdate(t, brand, { 'dry-run': true, dryRun: true });

    assert.deepStrictEqual(commands, [], 'the root leg only reports');
    const calls = readCalls(brand);
    assert.strictEqual(calls.length, 2, 'both targets were spawned');
    for (const call of calls) assert.deepStrictEqual(call.argv, ['update', '--dry-run']);
  });

  test('a picked run leaves the brand root alone — --target= names targets', async (t) => {
    const { brand } = stageBrand();
    jetpack.write(path.join(brand, 'package.json'), JSON.stringify({
      name: 'fixture-brand', private: true, workspaces: ['targets/*'],
      devDependencies: { '@omega.js/manager': '0.4.0' },
    }));

    const { commands } = await runRegistryUpdate(t, brand, { target: 'web' });

    assert.deepStrictEqual(commands, [], 'nothing ran for the root');
    assert.deepStrictEqual(readCalls(brand).map((c) => c.name), ['web']);
  });

  test('a root leg that moved the manager pin ends on the by-hand steps since the old version', async (t) => {
    const { brand, file } = stageManagerBrand();

    let commands;
    const lines = await captureLines(t, async () => {
      ({ commands } = await runRegistryUpdate(t, brand, {}, MANAGER_HELD));
    });
    assert.deepStrictEqual(commands, ['npm install @omega.js/manager@0.55.0 --save-dev --save-exact'], 'the pin moved');

    const tail = afterSummary(lines);
    const at = (text) => tail.findIndex((line) => line.includes(text));
    const header = at('By-hand steps since 0.54.1 (2):');
    const newest = at(`  ${NEWEST}: the update quarantine exempts the family`);
    const older = at(`  ${OLDER}: the backend and the router have exports maps`);
    const register = at(`Each entry's step is in: ${file}`);

    assert.ok(header >= 0, `the block opens after the summary:\n${lines.join('\n')}`);
    assert.ok(header < newest && newest < older && older < register, `entries newest first, then the register path:\n${tail.join('\n')}`);
    assert.strictEqual(at(NOT_DUE), -1, 'an entry older than the publish day is not due');
    assert.ok(!tail.some((line) => line.includes('ultimate-jekyll-manager')), 'an undated section is never an entry');
  });

  test('a moved pin with no publish time for the old version prints the one line naming the register', async (t) => {
    const { brand, file } = stageManagerBrand();
    const held = { ...MANAGER_HELD, time: { '0.55.0': day(20) } };

    const lines = await captureLines(t, () => runRegistryUpdate(t, brand, {}, held));

    const tail = afterSummary(lines);
    assert.ok(tail.some((line) => line.includes(`By-hand steps for every shape OMEGA changed since 0.54.1: ${file}`)), tail.join('\n'));
    assert.ok(!tail.some((line) => line.includes('By-hand steps since')), 'no counted header');
    assert.ok(!tail.some((line) => /\s{2}\d{4}-\d\d-\d\d: /.test(line)), 'no entry line');
  });

  test('--dry-run prints no by-hand block', async (t) => {
    const { brand } = stageManagerBrand();

    const lines = await captureLines(t, () => runRegistryUpdate(t, brand, { 'dry-run': true, dryRun: true }, MANAGER_HELD));

    assert.ok(!lines.some((line) => line.includes('By-hand steps')), lines.join('\n'));
    assert.ok(!lines.some((line) => line.includes('Each entry\'s step is in')), lines.join('\n'));
  });

  test('a run that did not move the manager pin prints no by-hand block', async (t) => {
    const { brand } = stageManagerBrand({ pin: '0.55.0' });

    let commands;
    const lines = await captureLines(t, async () => {
      ({ commands } = await runRegistryUpdate(t, brand, {}, MANAGER_HELD));
    });

    assert.deepStrictEqual(commands, [], 'the pin is already current');
    assert.ok(!lines.some((line) => line.includes('By-hand steps')), lines.join('\n'));
  });

  test('a moved pin with no due entry in the register prints no by-hand block', async (t) => {
    const register = `# Breaking changes\n\n## ${NOT_DUE}: an older shape\n\nAn older step.\n\n## ultimate-jekyll-manager → @omega.js/web\n\nThe legacy section.\n`;
    const { brand } = stageManagerBrand({ register });

    let commands;
    const lines = await captureLines(t, async () => {
      ({ commands } = await runRegistryUpdate(t, brand, {}, MANAGER_HELD));
    });

    assert.deepStrictEqual(commands, ['npm install @omega.js/manager@0.55.0 --save-dev --save-exact'], 'the pin moved');
    assert.ok(!lines.some((line) => line.includes('By-hand steps')), lines.join('\n'));
    assert.ok(!lines.some((line) => line.includes('Each entry\'s step is in')), lines.join('\n'));
  });
});
