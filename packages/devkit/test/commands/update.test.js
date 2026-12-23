/**
 * `omega update` core: classification, wanted-resolution, quarantine math,
 * file:-spec skipping, install selection, and install-command routing (npu vs
 * npm). Every lookup reads a real registry on a loopback port, set through the
 * env as npm's own is; the install is recorded, but for one through real npm.
 */
const assert = require('node:assert/strict');
const { describe, test, before, after, mkTmp } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');

const update = require('../../src/update.js');
const { startRegistry } = require('@omega.js/devkit/test/loopback-registry');
const { day, agedPackage, npmEnv } = require('../lib/_aged-package.js');

// ─── Fixtures ────────────────────────────────────────────────────────────────

// What the registry holds
const REGISTRY = {
  'stable-pkg': {
    latest: '1.4.2',
    versions: ['1.2.0', '1.2.3', '1.3.0', '1.4.0', '1.4.2', '2.0.0-beta.1'],
    time: { '1.4.2': day(120), '1.4.0': day(200) },
  },
  'fresh-pkg': {
    latest: '2.1.0',
    versions: ['2.0.0', '2.0.5', '2.1.0'],
    time: { '2.1.0': day(2), '2.0.5': day(90) },
  },
  'breaking-pkg': {
    latest: '3.0.0',
    versions: ['1.0.0', '1.1.0', '1.9.4', '3.0.0'],
    time: { '3.0.0': day(30), '1.9.4': day(400) },
  },
  'current-pkg': {
    latest: '5.5.5',
    versions: ['5.5.5'],
    time: { '5.5.5': day(1000) },
  },
  '@omega.js/web': {
    latest: '0.55.0',
    versions: ['0.54.1', '0.55.0'],
    time: { '0.55.0': day(1), '0.54.1': day(30) },
  },
  'day-old-pkg': {
    latest: '1.1.0',
    versions: ['1.0.0', '1.1.0'],
    time: { '1.1.0': day(1), '1.0.0': day(60) },
  },
  // 0.x, where the second number is the breaking one
  'alpha-pkg': {
    latest: '0.18.0',
    versions: ['0.16.0', '0.16.2', '0.18.0'],
    time: { '0.18.0': day(40), '0.16.2': day(80) },
  },
  // `latest` is old and breaking, and the one release in range is too young
  'patched-pkg': {
    latest: '0.18.0',
    versions: ['0.16.0', '0.16.2', '0.18.0'],
    time: { '0.18.0': day(40), '0.16.2': day(1), '0.16.0': day(90) },
  },
  // A release too young to take, over one that has waited long enough
  'weekly-pkg': {
    latest: '0.35.5',
    versions: ['0.35.2', '0.35.4', '0.35.5'],
    time: { '0.35.5': day(0), '0.35.4': day(32), '0.35.2': day(90) },
  },
  // `latest` is too young, and an old release past it sits under another tag
  'tagged-pkg': {
    latest: '3.1.0',
    versions: ['2.0.0', '3.0.0', '3.1.0', '4.0.0'],
    time: { '4.0.0': day(200), '3.1.0': day(1), '3.0.0': day(30), '2.0.0': day(400) },
  },
  'workkit-core': {
    latest: '0.119.1',
    versions: ['0.119.0', '0.119.1'],
    time: { '0.119.1': day(1), '0.119.0': day(3) },
  },
};

// The env npm is set to that registry in, once it listens
let env;

/** Stage a target dir with a package.json and optional installed copies. */
function stageTarget(manifest, installed = {}) {
  const dir = mkTmp('devkit-update-');
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(manifest));
  for (const [name, version] of Object.entries(installed)) {
    const pkgDir = path.join(dir, 'node_modules', ...name.split('/'));
    fs.mkdirSync(pkgDir, { recursive: true });
    fs.writeFileSync(path.join(pkgDir, 'package.json'), JSON.stringify({ name, version }));
  }
  return dir;
}

// ─── Apply selection ─────────────────────────────────────────────────────────

async function fixtureRows(minAge = 7) {
  const dir = stageTarget({
    name: 'sel',
    dependencies: { 'stable-pkg': '^1.2.3', 'fresh-pkg': '^2.0.0' },
    devDependencies: { 'breaking-pkg': '^1.0.0' },
  }, { 'stable-pkg': '1.2.3', 'fresh-pkg': '2.0.5', 'breaking-pkg': '1.0.0' });
  const report = await update.buildUpdateReport({ dir, env, minAge });
  return report.rows;
}

// ─── The verb body ───────────────────────────────────────────────────────────

function collectLogger() {
  const lines = [];
  return { lines, log: (line) => lines.push(String(line)), warn: (line) => lines.push(`WARN ${line}`) };
}

/**
 * `omega update` over one dependency at its manifest version, its installs recorded.
 * @param {string} name
 * @param {string} spec - What the manifest holds
 * @param {object} [flags] - The run's flags
 * @returns {Promise<{ commands: string[], lines: string[], selection: object|null }>}
 */
async function runOver(name, spec, flags = {}) {
  const dir = stageTarget({ name: 'one', dependencies: { [name]: spec } }, { [name]: spec.replace(/^[~^]/, '') });
  const logger = collectLogger();
  const commands = [];
  const { selection } = await update.runUpdate({ dir, logger, env, hasNpu: false, execFn: (command) => commands.push(command), ...flags });
  return { commands, lines: logger.lines, selection };
}

// ─── The quarantine allowlist ────────────────────────────────────────────────

/** One run holding a family release and a third-party release, both 1 day old. */
async function familyReport() {
  const dir = stageTarget({
    name: 'family',
    dependencies: { '@omega.js/web': '0.54.1', 'day-old-pkg': '^1.0.0' },
  }, { '@omega.js/web': '0.54.1', 'day-old-pkg': '1.0.0' });
  const report = await update.buildUpdateReport({ dir, env });
  return report;
}

describe('update', () => {
  let registry;
  before(async () => {
    registry = await startRegistry(REGISTRY);
    env = registry.env;
  });
  after(() => registry.close());

  // ─── Version math ────────────────────────────────────────────────────────────
  test('classifyBump: patch / minor / major / equal', () => {
    const bump = (from, to) => update.classifyBump(from, to, 'stable-pkg');
    assert.strictEqual(bump('1.2.3', '1.2.9'), 'patch');
    assert.strictEqual(bump('1.2.3', '1.5.0'), 'minor');
    assert.strictEqual(bump('1.2.3', '2.0.0'), 'major');
    assert.strictEqual(bump('1.2.3', '1.2.3'), null);
    assert.strictEqual(bump('nonsense', '1.0.0'), null);
  });

  test('classifyBump: a 0.x minor and a 0.0.x patch are breaking', () => {
    const bump = (from, to) => update.classifyBump(from, to, 'alpha-pkg');
    assert.strictEqual(bump('0.1.0', '0.2.0'), 'major');
    assert.strictEqual(bump('0.1.0', '0.1.5'), 'patch');
    assert.strictEqual(bump('0.0.1', '0.0.2'), 'major');
  });

  test('classifyBump: in the @omega.js family only a new first number is breaking', () => {
    assert.strictEqual(update.classifyBump('0.54.1', '0.55.0', '@omega.js/web'), 'minor');
    assert.strictEqual(update.classifyBump('0.55.0', '1.0.0', '@omega.js/web'), 'major');
  });

  test('compareVersions: ordering incl. prerelease-before-release', () => {
    assert.strictEqual(update.compareVersions('1.2.3', '1.10.0'), -1);
    assert.strictEqual(update.compareVersions('2.0.0-beta.1', '2.0.0'), -1);
    assert.strictEqual(update.compareVersions('2.0.0', '2.0.0'), 0);
  });

  test('resolveWanted: caret / tilde / exact / star / x-range, prereleases excluded', () => {
    const versions = REGISTRY['stable-pkg'].versions;
    assert.strictEqual(update.resolveWanted('^1.2.0', versions), '1.4.2');
    assert.strictEqual(update.resolveWanted('~1.2.0', versions), '1.2.3');
    assert.strictEqual(update.resolveWanted('1.3.0', versions), '1.3.0');
    assert.strictEqual(update.resolveWanted('*', versions), '1.4.2', 'star never picks the 2.0.0-beta.1 prerelease');
    assert.strictEqual(update.resolveWanted('1.2.x', versions), '1.2.3');
    assert.strictEqual(update.resolveWanted('1', versions), '1.4.2');
  });

  test('resolveWanted: 0.x caret pins the minor, 0.0.x the patch', () => {
    const versions = ['0.0.1', '0.0.2', '0.2.0', '0.2.9', '0.3.0'];
    assert.strictEqual(update.resolveWanted('^0.2.0', versions), '0.2.9');
    assert.strictEqual(update.resolveWanted('^0.0.1', versions), '0.0.1');
  });

  test('isRegistrySpec: file/link/git/url/shorthand specs are non-registry', () => {
    for (const spec of ['file:../../omega/packages/web', 'link:../x', 'workspace:*', 'git+https://x.test/r.git', 'github:o/r', 'https://x.test/a.tgz', 'owner/repo']) {
      assert.strictEqual(update.isRegistrySpec(spec), false, spec);
    }
    for (const spec of ['^1.2.3', '~0.0.1', '1.2.3', '*', 'latest']) {
      assert.strictEqual(update.isRegistrySpec(spec), true, spec);
    }
  });

  // ─── Report ──────────────────────────────────────────────────────────────────
  test('buildUpdateReport: rows classify, quarantine flags, file: specs skipped', async () => {
    const dir = stageTarget({
      name: 'fixture-target',
      dependencies: {
        'stable-pkg': '^1.2.3',
        'fresh-pkg': '^2.0.0',
        '@omega.js/web': 'file:../../omega/packages/web',
      },
      devDependencies: {
        'breaking-pkg': '^1.0.0',
        'current-pkg': '^5.5.5',
      },
    }, { 'stable-pkg': '1.2.3', 'fresh-pkg': '2.0.5', 'breaking-pkg': '1.0.0', 'current-pkg': '5.5.5' });

    const report = await update.buildUpdateReport({ dir, env, minAge: 7 });

    assert.strictEqual(report.project, 'fixture-target');
    assert.deepStrictEqual(report.locals, [{ name: '@omega.js/web', group: 'prod', spec: 'file:../../omega/packages/web' }]);

    const names = report.rows.map((row) => row.name);
    assert.ok(!names.includes('current-pkg'), 'fully-current dep does not clutter the report');
    assert.ok(!names.includes('@omega.js/web'), 'file: spec never reaches the registry');

    const stable = report.rows.find((row) => row.name === 'stable-pkg');
    assert.strictEqual(stable.installed, '1.2.3');
    assert.strictEqual(stable.wanted, '1.4.2');
    assert.strictEqual(stable.latest, '1.4.2');
    assert.strictEqual(stable.bump, 'minor');
    assert.strictEqual(stable.quarantined, false, '120-day-old release is not fresh');
    assert.strictEqual(stable.group, 'prod');

    const fresh = report.rows.find((row) => row.name === 'fresh-pkg');
    assert.strictEqual(fresh.ageDays, 2);
    assert.strictEqual(fresh.quarantined, true, '2-day-old latest is quarantined at min-age 7');

    const breaking = report.rows.find((row) => row.name === 'breaking-pkg');
    assert.strictEqual(breaking.bump, 'major');
    assert.deepStrictEqual(breaking.versions, ['1.0.0', '1.1.0', '1.9.4', '3.0.0'], 'every published version');
    assert.strictEqual(breaking.group, 'dev');

    // prod rows sort before dev rows
    assert.ok(names.indexOf('fresh-pkg') < names.indexOf('breaking-pkg'), 'prod group first');
  });

  test('buildUpdateReport: quarantine clears once installed matches latest, and at min-age 0', async () => {
    const dir = stageTarget({ name: 'x', dependencies: { 'fresh-pkg': '^2.1.0' } }, { 'fresh-pkg': '2.1.0' });
    const report = await update.buildUpdateReport({ dir, env, minAge: 7 });
    assert.strictEqual(report.rows.length, 0, 'installed latest = nothing to report');

    const dir2 = stageTarget({ name: 'y', dependencies: { 'fresh-pkg': '^2.0.0' } }, { 'fresh-pkg': '2.0.5' });
    const report2 = await update.buildUpdateReport({ dir: dir2, env, minAge: 0 });
    assert.strictEqual(report2.rows[0].quarantined, false, 'min-age 0 disables the quarantine');
  });

  test('buildUpdateReport: lookup failure surfaces as a row error, not a crash', async () => {
    const dir = stageTarget({ name: 'z', dependencies: { 'missing-pkg': '^1.0.0' } });
    const report = await update.buildUpdateReport({ dir, env });
    assert.strictEqual(report.rows[0].error, 'not on the registry (unpublished?)');
  });

  test('selectUpdates: default = non-breaking + non-quarantined; majors and fresh releases held', async () => {
    const rows = await fixtureRows();
    const selection = update.selectUpdates(rows, { minAge: 7 });

    assert.deepStrictEqual(selection.updates, [
      { name: 'stable-pkg', group: 'prod', spec: '^1.2.3', from: '1.2.3', to: '1.4.2', bump: 'minor' },
      { name: 'breaking-pkg', group: 'dev', spec: '^1.0.0', from: '1.0.0', to: '1.9.4', bump: 'minor' },
    ], 'minor tier applies; breaking-pkg rides to its same-major top, never 3.0.0');

    assert.strictEqual(selection.quarantined.length, 1);
    assert.strictEqual(selection.quarantined[0].name, 'fresh-pkg');
    assert.strictEqual(selection.quarantined[0].ageDays, 2);
    assert.strictEqual(selection.quarantined[0].instead, null, '2.0.5 is above the manifest\'s 2.0.0, and is the copy installed already');

    assert.deepStrictEqual(selection.majorsHeld, [{ name: 'breaking-pkg', from: '1.0.0', to: '3.0.0' }]);
  });

  test('selectUpdates: with --major the fallback under a young latest stops at latest, never a release past it under another tag', async () => {
    const { selection } = await runOver('tagged-pkg', '^2.0.0', { major: true });

    assert.deepStrictEqual(selection.updates.map(({ from, to }) => ({ from, to })), [{ from: '2.0.0', to: '3.0.0' }]);
    assert.deepStrictEqual(selection.quarantined.map(({ to, instead }) => ({ to, instead })), [{ to: '3.1.0', instead: '3.0.0' }]);
  });

  test('selectUpdates: a young version already installed is the one taken, and nothing is held', async () => {
    const dir = stageTarget({ name: 'in', dependencies: { 'weekly-pkg': '^0.35.2' } }, { 'weekly-pkg': '0.35.5' });
    const { rows } = await update.buildUpdateReport({ dir, env, minAge: 7 });
    const selection = update.selectUpdates(rows, { minAge: 7 });

    assert.deepStrictEqual(selection.updates.map(({ to }) => to), ['0.35.5']);
    assert.deepStrictEqual(selection.quarantined, []);
  });

  test('selectUpdates: --major unlocks latest; --min-age 0 releases the quarantine', async () => {
    const rows = await fixtureRows();
    const withMajor = update.selectUpdates(rows, { major: true, minAge: 7 });
    const breaking = withMajor.updates.find((entry) => entry.name === 'breaking-pkg');
    assert.deepStrictEqual(breaking, { name: 'breaking-pkg', group: 'dev', spec: '^1.0.0', from: '1.0.0', to: '3.0.0', bump: 'major' });
    assert.strictEqual(withMajor.majorsHeld.length, 0);

    const forced = update.selectUpdates(rows, { minAge: 0 });
    assert.ok(forced.updates.some((entry) => entry.name === 'fresh-pkg' && entry.to === '2.1.0'), 'quarantine lifted');
    assert.strictEqual(forced.quarantined.length, 0);
  });

  // ─── Install command routing ─────────────────────────────────────────────────
  test('buildInstallCommands: npu when present, npm otherwise; dev group gets --save-dev', () => {
    const updates = [
      { name: 'a', group: 'prod', spec: '^1.0.0', from: '1.0.0', to: '1.1.0' },
      { name: 'b', group: 'dev', spec: '^2.0.0', from: '2.0.0', to: '2.0.1' },
    ];
    assert.deepStrictEqual(update.buildInstallCommands(updates, { hasNpu: true }), [
      { command: 'npu install a@1.1.0', group: 'prod' },
      { command: 'npu install b@2.0.1 --save-dev', group: 'dev' },
    ]);
    assert.deepStrictEqual(update.buildInstallCommands(updates, { hasNpu: false })[0].command, 'npm install a@1.1.0');
  });

  test('buildInstallCommands: a range keeps its shape: ^ bare, ~ and an exact pin by their own save flag', () => {
    const updates = [
      { name: 'a', group: 'prod', spec: '1.0.0', from: '1.0.0', to: '1.1.0' },
      { name: 'b', group: 'prod', spec: '~1.0.0', from: '1.0.0', to: '1.0.4' },
      { name: 'c', group: 'prod', spec: '^1.0.0', from: '1.0.0', to: '1.2.0' },
    ];

    assert.deepStrictEqual(update.buildInstallCommands(updates, { hasNpu: false }), [
      { command: 'npm install c@1.2.0', group: 'prod' },
      { command: 'npm install b@1.0.4 --save-prefix="~"', group: 'prod' },
      { command: 'npm install a@1.1.0 --save-exact', group: 'prod' },
    ]);
  });

  test('buildInstallCommands: an @omega.js dep installs --save-exact whatever its spec, so a hand-typed range heals to the family pin', () => {
    const updates = [
      { name: 'a', group: 'prod', spec: '^1.0.0', from: '1.0.0', to: '1.1.0' },
      { name: '@omega.js/web', group: 'prod', spec: '^0.4.0', from: '0.4.0', to: '0.5.0' },
      { name: '@omega.js/manager', group: 'dev', spec: '0.4.0', from: '0.4.0', to: '0.5.0' },
    ];

    assert.deepStrictEqual(update.buildInstallCommands(updates, { hasNpu: false }), [
      { command: 'npm install a@1.1.0', group: 'prod' },
      { command: 'npm install @omega.js/web@0.5.0 --save-exact', group: 'prod' },
      { command: 'npm install @omega.js/manager@0.5.0 --save-dev --save-exact', group: 'dev' },
    ]);
  });

  test('runUpdate --dry-run: reports and installs nothing, no exec ever fires', async () => {
    const dir = stageTarget({ name: 'ro', dependencies: { 'stable-pkg': '^1.2.3' } }, { 'stable-pkg': '1.2.3' });
    const logger = collectLogger();
    const calls = [];

    const result = await update.runUpdate({
      dir, logger, env, dryRun: true,
      execFn: (cmd) => calls.push(cmd),
      hasNpu: true,
    });

    assert.strictEqual(calls.length, 0, 'a dry run never installs');
    assert.strictEqual(result.selection, null);
    assert.ok(logger.lines.some((line) => line.includes('stable-pkg')), 'table row printed');
    assert.ok(logger.lines.some((line) => line.includes('--dry-run') && line.includes('`omega update` installs')), 'dry-run hint names what a bare run does');
    assert.ok(!logger.lines.some((line) => line.includes('--apply')), 'no retired switch in the output');
  });

  test('runUpdate bare: installs via npu, holds quarantined + majors, warns on missing npu', async () => {
    const dir = stageTarget({
      name: 'ap',
      dependencies: { 'stable-pkg': '^1.2.3', 'fresh-pkg': '^2.0.0' },
      devDependencies: { 'breaking-pkg': '^1.0.0' },
    }, { 'stable-pkg': '1.2.3', 'fresh-pkg': '2.0.5', 'breaking-pkg': '1.0.0' });

    const logger = collectLogger();
    const calls = [];
    const result = await update.runUpdate({
      dir, logger, env, hasNpu: true,
      execFn: (cmd, opts) => calls.push({ cmd, cwd: opts.cwd }),
    });

    assert.deepStrictEqual(calls.map((call) => call.cmd), [
      'npu install stable-pkg@1.4.2',
      'npu install breaking-pkg@1.9.4 --save-dev',
    ]);
    assert.strictEqual(calls[0].cwd, dir, 'installs run in the target dir');
    assert.ok(logger.lines.some((line) => line.startsWith('WARN held fresh-pkg@2.1.0')), 'quarantine hold logged');
    assert.ok(logger.lines.some((line) => line.includes('--major to include')), 'major hold logged');
    assert.strictEqual(result.selection.updates.length, 2);

    // npm fallback path warns loudly
    const logger2 = collectLogger();
    const calls2 = [];
    await update.runUpdate({
      dir, logger: logger2, env, hasNpu: false,
      execFn: (cmd) => calls2.push(cmd),
    });
    assert.ok(calls2.every((cmd) => cmd.startsWith('npm install')), 'plain npm fallback');
    assert.ok(logger2.lines.some((line) => line.includes('WITHOUT the Socket supply-chain firewall')), 'loud note');
  });

  test('runUpdate --force-fresh: quarantined release installs', async () => {
    const dir = stageTarget({ name: 'ff', dependencies: { 'fresh-pkg': '^2.0.0' } }, { 'fresh-pkg': '2.0.5' });
    const calls = [];
    await update.runUpdate({
      dir, logger: collectLogger(), env,
      forceFresh: true, hasNpu: true,
      execFn: (cmd) => calls.push(cmd),
    });
    assert.deepStrictEqual(calls, ['npu install fresh-pkg@2.1.0']);
  });

  test('runUpdate bare: an exact 0.x pin takes the patch and holds the next minor as breaking', async () => {
    const { commands, selection } = await runOver('alpha-pkg', '0.16.0');

    assert.deepStrictEqual(commands, ['npm install alpha-pkg@0.16.2 --save-exact']);
    assert.deepStrictEqual(selection.majorsHeld, [{ name: 'alpha-pkg', from: '0.16.0', to: '0.18.0' }]);
  });

  test('runUpdate --major: the same pin moves to the next 0.x minor, still exact', async () => {
    const { commands } = await runOver('alpha-pkg', '0.16.0', { major: true });
    assert.deepStrictEqual(commands, ['npm install alpha-pkg@0.18.0 --save-exact']);
  });

  test('runUpdate through real npm: the manifest holds the moved pin with no prefix', async (t) => {
    const own = await startRegistry({ 'pinned-pkg': agedPackage('pinned-pkg', { '1.0.0': 90, '1.0.1': 30 }) });
    t.after(own.close);
    const dir = stageTarget({ name: 'pinned', version: '1.0.0', private: true, dependencies: { 'pinned-pkg': '1.0.0' } });
    const logger = collectLogger();

    await update.runUpdate({ dir, logger, env: npmEnv(own), hasNpu: false });

    const { dependencies } = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    assert.deepStrictEqual(dependencies, { 'pinned-pkg': '1.0.1' }, logger.lines.join('\n'));
  });

  test('runUpdate bare: a release too young never blocks the older one under it, and the held line names both', async () => {
    const { commands, lines, selection } = await runOver('weekly-pkg', '^0.35.2');

    assert.deepStrictEqual(commands, ['npm install weekly-pkg@0.35.4']);
    assert.deepStrictEqual(selection.quarantined.map(({ name, to, ageDays, instead }) => ({ name, to, ageDays, instead })), [
      { name: 'weekly-pkg', to: '0.35.5', ageDays: 0, instead: '0.35.4' },
    ]);
    assert.ok(lines.some((line) => line.startsWith('WARN held weekly-pkg@0.35.5') && line.includes('installing 0.35.4 instead')), lines.join('\n'));
  });

  test('runUpdate --dry-run: the row of a release too young names the version a run takes, and nothing installs', async () => {
    const { commands, lines } = await runOver('weekly-pkg', '^0.35.2', { dryRun: true });

    assert.deepStrictEqual(commands, []);
    assert.match(lines.join('\n'), /weekly-pkg.*QUARANTINED, takes 0\.35\.4/);
  });

  test('runUpdate --dry-run: a row reads QUARANTINED when the release in range is the young one, though latest is old', async () => {
    const { lines } = await runOver('patched-pkg', '^0.16.0', { dryRun: true });
    assert.match(lines.join('\n'), /patched-pkg.*QUARANTINED/);
  });

  test('updateFlags: the four flags of a command line, and nothing else it holds', () => {
    assert.deepStrictEqual(
      update.updateFlags({ _: ['update'], 'dry-run': true, dryRun: true, major: true, 'min-age': '3', minAge: '3', 'force-fresh': true, forceFresh: true, only: ['x'] }),
      { dryRun: true, major: true, minAge: '3', forceFresh: true },
    );
  });

  test('formatReport: QUARANTINED status + legends + local skips', async () => {
    const dir = stageTarget({
      name: 'fmt',
      dependencies: { 'fresh-pkg': '^2.0.0', 'breaking-pkg': '^1.0.0', '@omega.js/web': 'file:../x' },
    }, { 'fresh-pkg': '2.0.5', 'breaking-pkg': '1.0.0' });
    const report = await update.buildUpdateReport({ dir, env, minAge: 7 });
    const lines = update.formatReport(report, { minAge: 7 });

    assert.ok(lines.some((line) => line.includes('fresh-pkg') && line.includes('QUARANTINED')));
    // The legend names the run's own number of days
    for (const minAge of [7, 30]) {
      const legend = update.formatReport(report, { minAge }).find((line) => line.startsWith('QUARANTINED ='));
      assert.match(legend ?? '', new RegExp(`\\b${minAge}\\b`));
    }
    assert.ok(lines.some((line) => line.includes('major = breaking')));
    assert.ok(lines.some((line) => line.includes('skipped @omega.js/web (file:../x)')));
  });

  test('QUARANTINE_EXEMPT: the one allowlist holds the @omega.js family and workkit-core', () => {
    assert.deepStrictEqual(update.QUARANTINE_EXEMPT, ['@omega.js/*', 'workkit-core']);
  });

  test('a 1-day-old workkit-core release in the same range is taken, never held', async () => {
    const { commands, selection } = await runOver('workkit-core', '^0.119.0');

    assert.deepStrictEqual(commands, ['npm install workkit-core@0.119.1']);
    assert.deepStrictEqual(selection.quarantined, []);
  });

  test('isQuarantineExempt: a name under the scope matches; a look-alike scope or bare name does not', () => {
    assert.strictEqual(update.isQuarantineExempt('@omega.js/web'), true);
    assert.strictEqual(update.isQuarantineExempt('@omega.js/manager'), true);
    assert.strictEqual(update.isQuarantineExempt('@omega.jsx/web'), false);
    assert.strictEqual(update.isQuarantineExempt('omega.js'), false);
  });

  test('buildUpdateReport: a 1-day-old family release is never QUARANTINED', async () => {
    const report = await familyReport();

    const family = report.rows.find((row) => row.name === '@omega.js/web');
    assert.strictEqual(family.latest, '0.55.0');
    assert.strictEqual(family.ageDays, 1);
    assert.strictEqual(family.quarantined, false, 'the family is exempt from the age hold');

    const lines = update.formatReport(report, { minAge: 7 });
    const familyLines = lines.filter((line) => line.includes('@omega.js/web') && line.includes('0.55.0'));
    assert.ok(familyLines.length > 0, 'the family row prints');
    assert.ok(familyLines.every((line) => !line.includes('QUARANTINED')), 'and never as QUARANTINED');
  });

  test('selectUpdates: the 1-day-old family release installs at the default min-age', async () => {
    const { rows } = await familyReport();
    const selection = update.selectUpdates(rows);

    assert.ok(selection.updates.some((entry) => entry.name === '@omega.js/web' && entry.to === '0.55.0'), 'the family moves');
    assert.ok(!selection.quarantined.some((entry) => entry.name === '@omega.js/web'), 'and is not held');
  });

  test('a 1-day-old third-party release in the same run is still held', async () => {
    const report = await familyReport();

    const thirdParty = report.rows.find((row) => row.name === 'day-old-pkg');
    assert.strictEqual(thirdParty.quarantined, true, 'the exemption never reaches a third-party package');

    const selection = update.selectUpdates(report.rows);
    assert.ok(selection.quarantined.some((entry) => entry.name === 'day-old-pkg'), 'listed as held');
    assert.ok(!selection.updates.some((entry) => entry.name === 'day-old-pkg'), 'and not installed');
  });

  test('formatReport: with a held row, the legend names the exempt family', async () => {
    // No @omega.js row or local in this run, so any line naming the family is the legend
    const dir = stageTarget({ name: 'legend', dependencies: { 'fresh-pkg': '^2.0.0' } }, { 'fresh-pkg': '2.0.5' });
    const report = await update.buildUpdateReport({ dir, env, minAge: 7 });
    const lines = update.formatReport(report, { minAge: 7 });

    assert.ok(lines.some((line) => line.includes('fresh-pkg') && line.includes('QUARANTINED')), 'a held row');
    assert.ok(lines.some((line) => line.includes('@omega.js')), `the legend names the family:\n${lines.join('\n')}`);
  });
});
