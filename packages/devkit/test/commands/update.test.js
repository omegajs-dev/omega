/**
 * `omega update` core: classification, wanted-resolution, the hold npm's own
 * settings put on young releases, file:-spec skipping, install selection, and
 * install-command routing (npu vs npm). Every lookup reads a real registry on a
 * loopback port, set through the env as npm's own is; an install is recorded,
 * but in the cases named for real npm.
 */
const assert = require('node:assert/strict');
const { describe, test, before, after, mkTmp, writeTree } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');

const update = require('../../src/update.js');
const { startRegistry } = require('@omega.js/devkit/test/loopback-registry');
const { recordTools, NO_RECORDED_TOOLS } = require('@omega.js/devkit/test/recorded-tools');
const { day, agedPackage, npmEnv, youngReleases, WAITS_BUT_OWN, noExcludeList } = require('../lib/_aged-package.js');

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
};

// The env npm is set to that registry in, once it listens, on a user file that sets nothing
let env;

// What an npm with no wait answers, and one that takes nothing of the last 7 days. The date
// is a noon, so it reads as one day in every zone.
const NO_HOLD = { before: null, exempt: [] };
const WEEK_AGO = day(7).slice(0, 10);
const WEEK_HOLD = { before: new Date(`${WEEK_AGO}T12:00:00.000Z`), exempt: [] };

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

async function fixtureRows() {
  const dir = stageTarget({
    name: 'sel',
    dependencies: { 'stable-pkg': '^1.2.3', 'fresh-pkg': '^2.0.0' },
    devDependencies: { 'breaking-pkg': '^1.0.0' },
  }, { 'stable-pkg': '1.2.3', 'fresh-pkg': '2.0.5', 'breaking-pkg': '1.0.0' });
  const report = await update.buildUpdateReport({ dir, env, hold: WEEK_HOLD });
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
 * @param {object} [flags] - The run's flags, and its `hold` where that is not the week's
 * @returns {Promise<{ commands: string[], lines: string[], selection: object|null }>}
 */
async function runOver(name, spec, flags = {}) {
  const dir = stageTarget({ name: 'one', dependencies: { [name]: spec } }, { [name]: spec.replace(/^[~^]/, '') });
  const logger = collectLogger();
  const commands = [];
  const { selection } = await update.runUpdate({
    dir, logger, env, hold: WEEK_HOLD, hasNpu: false, execFn: (command) => commands.push(command), ...flags,
  });
  return { commands, lines: logger.lines, selection };
}

describe('update', () => {
  let registry;
  before(async () => {
    registry = await startRegistry(REGISTRY);
    env = npmEnv(registry);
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

  // ─── What npm holds back ─────────────────────────────────────────────────────
  // Each text is what that npm prints when asked for the four settings
  const NOW = new Date('2026-12-24T08:53:00.000Z');

  test('parseHold: an npm that holds no age takes no date from a written one, and reads no list', () => {
    for (const version of ['10.9.9', '11.6.2']) {
      const answer = `npm-version=${version}\nbefore=null\nmin-release-age=3\nmin-release-age-exclude=own,@x/*\n`;
      assert.deepStrictEqual(update.parseHold(answer, { now: NOW }), { before: null, exempt: [] }, version);
    }
  });

  test('parseHold: npm 11.13 answers a written age as its date, and reads no list', () => {
    const answer = [
      'npm-version=11.13.0',
      'before=Mon Dec 21 2026 00:53:00 GMT-0800 (Pacific Standard Time)',
      'min-release-age=null',
      'min-release-age-exclude=own,@x/*\n',
    ].join('\n');
    assert.deepStrictEqual(update.parseHold(answer, { now: NOW }), { before: new Date('2026-12-21T08:53:00.000Z'), exempt: [] });
  });

  test('parseHold: from npm 11.17 a written age is the date that many days back, and the list counts', () => {
    // The space is the one a person typed after the comma
    for (const [version, list] of [['11.17.0', 'own,@x/*'], ['12.2.2', 'own, @x/*']]) {
      const answer = `npm-version=${version}\nbefore=null\nmin-release-age=3\nmin-release-age-exclude=${list}\n`;
      assert.deepStrictEqual(update.parseHold(answer, { now: NOW }), { before: new Date('2026-12-21T08:53:00.000Z'), exempt: ['own', '@x/*'] }, version);
    }
  });

  test('parseHold: settings nobody wrote are no date and no names, however npm spells them', () => {
    for (const unset of ['null', 'undefined', '']) {
      const answer = `npm-version=11.17.0\nbefore=${unset}\nmin-release-age=${unset}\nmin-release-age-exclude=${unset}\n`;
      assert.deepStrictEqual(update.parseHold(answer, { now: NOW }), { before: null, exempt: [] }, `"${unset}"`);
    }
    // What npm prints for a written `before` that is no date
    assert.deepStrictEqual(update.parseHold('npm-version=11.17.0\nbefore=Invalid Date\nmin-release-age=null\n', { now: NOW }), { before: null, exempt: [] }, 'no date');
    assert.deepStrictEqual(update.parseHold('npm-version=11.17.0\nbefore=Invalid Date\nmin-release-age=3\n', { now: NOW }).before, new Date('2026-12-21T08:53:00.000Z'), 'no date, beside an age');
  });

  test('readHold: a brand\'s own .npmrc answers the same from its root and from a workspace folder', async () => {
    const brand = writeTree({
      '.npmrc': 'before=2026-12-01T00:00:00.000Z\n',
      'package.json': JSON.stringify({ name: 'brand', private: true, workspaces: ['targets/*'] }),
      'targets/site/package.json': JSON.stringify({ name: 'site', private: true }),
    }, 'devkit-hold-');

    const atRoot = await update.readHold({ dir: brand, hasNpu: false, env });
    assert.deepStrictEqual(atRoot.before, new Date('2026-12-01T00:00:00.000Z'));
    assert.deepStrictEqual(await update.readHold({ dir: path.join(brand, 'targets', 'site'), hasNpu: false, env }), atRoot);
  });

  for (const [where, folder] of [['of its own', 'alone'], ['that is a workspace of a bigger root', 'bigger/brand']]) {
    test(`readHold: a wait in npm's global settings file counts for a brand ${where}`, async () => {
      const site = JSON.stringify({ name: 'site', private: true });
      const brand = JSON.stringify({ name: 'brand', private: true, workspaces: ['targets/*'] });
      const root = writeTree({
        'global/etc/npmrc': 'before=2026-12-01T00:00:00.000Z\n',
        'alone/package.json': brand,
        'alone/targets/site/package.json': site,
        'bigger/package.json': JSON.stringify({ name: 'bigger', private: true, workspaces: ['brand'] }),
        'bigger/brand/package.json': brand,
        'bigger/brand/targets/site/package.json': site,
      }, 'devkit-global-hold-');
      // `npm test` names the global file and folder to all it starts, and either name would win over PREFIX
      const typed = Object.fromEntries(Object.entries(env).filter(([name]) => !/^npm_config_(globalconfig|prefix)$/i.test(name)));

      const hold = await update.readHold({ dir: path.join(root, folder, 'targets', 'site'), hasNpu: false, env: { ...typed, PREFIX: path.join(root, 'global') } });

      assert.deepStrictEqual(hold.before, new Date('2026-12-01T00:00:00.000Z'));
    });
  }

  test('readHold: where npu does the install it is npu that is asked, so a wait of its own counts', { skip: NO_RECORDED_TOOLS }, async () => {
    const answer = 'npm-version=11.17.0\nbefore=Tue Dec 01 2026 00:00:00 GMT+0000 (Coordinated Universal Time)\nmin-release-age=null\nmin-release-age-exclude=\n';
    const { PATH } = recordTools({ npu: { 'npm config get': { stdout: answer } } }).env;

    const hold = await update.readHold({ dir: stageTarget({ name: 'asked' }), hasNpu: true, env: { ...env, PATH } });

    assert.deepStrictEqual(hold.before, new Date('2026-12-01T00:00:00.000Z'));
  });

  test('isHeld: a release after the date is held, unless the list names its package or scope', () => {
    const hold = { before: new Date('2026-12-17T12:00:00.000Z'), exempt: ['own', '@x/*'] };
    const heldAt = (name, publishedAt) => update.isHeld({ name, publishedAt, hold });
    const [earlier, later] = ['2026-12-17T11:59:00.000Z', '2026-12-17T12:01:00.000Z'];

    assert.strictEqual(heldAt('dep', later), true, 'after the date');
    assert.strictEqual(heldAt('dep', earlier), false, 'before the date');
    assert.strictEqual(heldAt('own', later), false, 'a listed name');
    assert.strictEqual(heldAt('@x/web', later), false, 'a name under a listed scope');
    assert.strictEqual(heldAt('@xy/web', later), true, 'a look-alike scope');
    assert.strictEqual(heldAt('dep', undefined), false, 'no publish time');
  });

  // ─── Report ──────────────────────────────────────────────────────────────────
  test('buildUpdateReport: rows classify, a held release is flagged, file: specs skipped', async () => {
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

    const report = await update.buildUpdateReport({ dir, env, hold: WEEK_HOLD });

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
    assert.strictEqual(fresh.quarantined, true, 'a 2-day-old latest is held by a week\'s wait');

    const breaking = report.rows.find((row) => row.name === 'breaking-pkg');
    assert.strictEqual(breaking.bump, 'major');
    assert.deepStrictEqual(breaking.versions, ['1.0.0', '1.1.0', '1.9.4', '3.0.0'], 'every published version');
    assert.strictEqual(breaking.group, 'dev');

    // prod rows sort before dev rows
    assert.ok(names.indexOf('fresh-pkg') < names.indexOf('breaking-pkg'), 'prod group first');
  });

  test('buildUpdateReport: a held latest that is installed already leaves nothing to report', async () => {
    const dir = stageTarget({ name: 'x', dependencies: { 'fresh-pkg': '^2.1.0' } }, { 'fresh-pkg': '2.1.0' });
    const report = await update.buildUpdateReport({ dir, env, hold: WEEK_HOLD });
    assert.strictEqual(report.rows.length, 0, 'installed latest = nothing to report');
  });

  test('buildUpdateReport: lookup failure surfaces as a row error, not a crash', async () => {
    const dir = stageTarget({ name: 'z', dependencies: { 'missing-pkg': '^1.0.0' } });
    const report = await update.buildUpdateReport({ dir, env });
    assert.strictEqual(report.rows[0].error, 'not on the registry (unpublished?)');
  });

  test('selectUpdates: default = non-breaking and off the hold; majors and fresh releases held', async () => {
    const rows = await fixtureRows();
    const selection = update.selectUpdates(rows, { hold: WEEK_HOLD });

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
    const { rows } = await update.buildUpdateReport({ dir, env, hold: WEEK_HOLD });
    const selection = update.selectUpdates(rows, { hold: WEEK_HOLD });

    assert.deepStrictEqual(selection.updates.map(({ to }) => to), ['0.35.5']);
    assert.deepStrictEqual(selection.quarantined, []);
  });

  test('selectUpdates: --major unlocks latest', async () => {
    const rows = await fixtureRows();
    const withMajor = update.selectUpdates(rows, { major: true, hold: WEEK_HOLD });
    const breaking = withMajor.updates.find((entry) => entry.name === 'breaking-pkg');
    assert.deepStrictEqual(breaking, { name: 'breaking-pkg', group: 'dev', spec: '^1.0.0', from: '1.0.0', to: '3.0.0', bump: 'major' });
    assert.strictEqual(withMajor.majorsHeld.length, 0);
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
      dir, logger, env, hold: NO_HOLD, dryRun: true,
      execFn: (cmd) => calls.push(cmd),
      hasNpu: true,
    });

    assert.strictEqual(calls.length, 0, 'a dry run never installs');
    assert.strictEqual(result.selection, null);
    assert.ok(logger.lines.some((line) => line.includes('stable-pkg')), 'table row printed');
    assert.ok(logger.lines.some((line) => line.includes('--dry-run') && line.includes('`omega update` installs')), 'dry-run hint names what a bare run does');
    assert.ok(!logger.lines.some((line) => line.includes('--apply')), 'no retired switch in the output');
  });

  test('runUpdate bare: installs via npu with no age of its own, holds young releases + majors, warns on missing npu', async () => {
    const dir = stageTarget({
      name: 'ap',
      dependencies: { 'stable-pkg': '^1.2.3', 'fresh-pkg': '^2.0.0' },
      devDependencies: { 'breaking-pkg': '^1.0.0' },
    }, { 'stable-pkg': '1.2.3', 'fresh-pkg': '2.0.5', 'breaking-pkg': '1.0.0' });

    const logger = collectLogger();
    const calls = [];
    const result = await update.runUpdate({
      dir, logger, env, hold: WEEK_HOLD, hasNpu: true,
      execFn: (cmd, opts) => calls.push({ cmd, cwd: opts.cwd }),
    });

    assert.deepStrictEqual(calls.map((call) => call.cmd), [
      'npu install stable-pkg@1.4.2',
      'npu install breaking-pkg@1.9.4 --save-dev',
    ]);
    assert.strictEqual(calls[0].cwd, dir, 'installs run in the target dir');
    assert.ok(logger.lines.some((line) => line.startsWith('WARN held fresh-pkg@2.1.0') && line.includes(WEEK_AGO)), 'the hold is logged with its date');
    assert.ok(logger.lines.some((line) => line.includes('--major to include')), 'major hold logged');
    assert.strictEqual(result.selection.updates.length, 2);

    // npm fallback path warns loudly
    const logger2 = collectLogger();
    const calls2 = [];
    await update.runUpdate({
      dir, logger: logger2, env, hold: WEEK_HOLD, hasNpu: false,
      execFn: (cmd) => calls2.push(cmd),
    });
    assert.ok(calls2.every((cmd) => cmd.startsWith('npm install')), 'plain npm fallback');
    assert.ok(logger2.lines.some((line) => line.includes('WITHOUT the Socket supply-chain firewall')), 'loud note');
  });

  test('runUpdate --force-fresh: a hold holds nothing, and each install tells npm to wait no days', async () => {
    const dir = stageTarget({
      name: 'ff', dependencies: { 'fresh-pkg': '^2.0.0' }, devDependencies: { 'day-old-pkg': '^1.0.0' },
    }, { 'fresh-pkg': '2.0.5', 'day-old-pkg': '1.0.0' });
    const calls = [];
    const { selection } = await update.runUpdate({
      dir, logger: collectLogger(), env, hold: WEEK_HOLD,
      forceFresh: true, hasNpu: true,
      execFn: (cmd) => calls.push(cmd),
    });
    assert.deepStrictEqual(selection.quarantined, []);
    assert.deepStrictEqual(calls, [
      'npu install fresh-pkg@2.1.0 --min-release-age=0',
      'npu install day-old-pkg@1.1.0 --save-dev --min-release-age=0',
    ]);
  });

  test('runUpdate: a question npm fails stops the run with its message, before any install', async () => {
    const dir = stageTarget({ name: 'stopped', dependencies: { 'stable-pkg': '^1.2.3' } }, { 'stable-pkg': '1.2.3' });
    const commands = [];
    // npm refuses to start on one file as both the user's and the machine's settings
    const refused = { ...env, npm_config_globalconfig: env.npm_config_userconfig };

    await assert.rejects(update.runUpdate({
      dir, logger: collectLogger(), env: refused, hasNpu: false, execFn: (command) => commands.push(command),
    }), { message: /double-loading config/ });

    assert.deepStrictEqual(commands, []);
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

  test('runUpdate through real npm: a name on the person\'s own list moves to its day-old release, the rest are held, and npm takes the install', { skip: noExcludeList() }, async (t) => {
    const young = await startRegistry(youngReleases());
    t.after(young.close);
    const dir = stageTarget({
      name: 'waiting', version: '1.0.0', private: true, dependencies: { own: '^1.0.0', dep: '^1.0.0' },
    }, { own: '1.0.0', dep: '1.0.0' });
    const logger = collectLogger();

    const { selection } = await update.runUpdate({ dir, logger, env: npmEnv(young, WAITS_BUT_OWN), hasNpu: false });

    assert.deepStrictEqual(selection.quarantined.map(({ name, to }) => ({ name, to })), [{ name: 'dep', to: '1.1.0' }]);
    const { dependencies } = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    assert.deepStrictEqual(dependencies, { own: '^1.1.0', dep: '^1.0.0' }, logger.lines.join('\n'));
  });

  test('runUpdate bare: with no hold a day-old release is taken, and its row shows the age alone', async () => {
    const { commands, lines } = await runOver('day-old-pkg', '^1.0.0', { hold: NO_HOLD });

    assert.deepStrictEqual(commands, ['npm install day-old-pkg@1.1.0']);
    assert.match(lines.join('\n'), /day-old-pkg.*\(1d\)/);
    assert.doesNotMatch(lines.join('\n'), /QUARANTINED/);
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

  test('updateFlags: the three flags of a command line, and nothing else it holds', () => {
    assert.deepStrictEqual(
      update.updateFlags({ _: ['update'], 'dry-run': true, dryRun: true, major: true, 'min-age': '3', minAge: '3', 'force-fresh': true, forceFresh: true, only: ['x'] }),
      { dryRun: true, major: true, forceFresh: true },
    );
  });

  test('formatReport: QUARANTINED status + legends + local skips', async () => {
    const dir = stageTarget({
      name: 'fmt',
      dependencies: { 'fresh-pkg': '^2.0.0', 'breaking-pkg': '^1.0.0', '@omega.js/web': 'file:../x' },
    }, { 'fresh-pkg': '2.0.5', 'breaking-pkg': '1.0.0' });
    const report = await update.buildUpdateReport({ dir, env, hold: WEEK_HOLD });
    const lines = update.formatReport(report, { hold: WEEK_HOLD });

    assert.ok(lines.some((line) => line.includes('fresh-pkg') && line.includes('QUARANTINED')));
    const legend = lines.find((line) => line.startsWith('QUARANTINED ='));
    assert.ok(legend?.includes(WEEK_AGO), `the legend names the date npm holds from:\n${lines.join('\n')}`);
    assert.ok(lines.some((line) => line.includes('major = breaking')));
    assert.ok(lines.some((line) => line.includes('skipped @omega.js/web (file:../x)')));
  });
});
