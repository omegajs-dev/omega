// Tests for src/lib/claude-machine.js: the machine-wide half of the plugin
// delivery. The published copy is installed for the user from GitHub, moved
// there from an older folder record, updated when it falls behind the brand's
// OMEGA, and an omega developer's machine defaults to the local copy. Every
// call into `claude` goes through the injected execFn: here a fake machine in a
// throwaway config folder (test/lib/fake-claude.js), never the real ~/.claude.

const assert = require('node:assert/strict');
const { describe, test, captureConsole } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');

// A call that missed its `env` writes the user settings to a temp folder, never the real ~/.claude
require('../../lib/machine-floor.js');

const { machinePluginState, ensureMachinePlugin, ensureLocalDefault } = require('../../../src/lib/claude-machine.js');
const { createMachine } = require('../../lib/fake-claude.js');

const MONOREPO = path.join(__dirname, '..', '..', '..', '..', '..');
const LOCAL_MANIFEST_PATH = path.join(MONOREPO, '.claude-plugin', 'marketplace.local.json');
const PUBLISHED = { source: 'github', repo: 'Omega-JS-Stack/omega' };

/** The options that point a call at `fake`: its runner and an env of its own. */
const on = (fake) => ({ execFn: fake.exec, env: fake.claudeOnPath() });

/** True when some call holds these words in this order (flags may sit between). */
const ran = (calls, words) => calls.some((argv) => {
  let at = 0;
  for (const word of argv) if (word === words[at]) at++;
  return at === words.length;
});

const userScoped = (argv) => {
  const at = argv.findIndex((word) => word === '--scope' || word === '-s');
  return at === -1 || argv[at + 1] === 'user';
};

// ─── The developer switch ───────────────────────────────────────────

/**
 * The local copy is registered for the user through the CLI (a source record a
 * session starts on), declared in the user settings, on, and the published copy off.
 */
function assertLocalDefault(fake) {
  const { records, settings } = fake.state();
  const local = { source: 'file', path: LOCAL_MANIFEST_PATH };
  assert.deepStrictEqual((records['omega-local'] || {}).source, local, `omega-local has a source record: ${JSON.stringify(fake.state())}`);
  assert.deepStrictEqual(((settings.extraKnownMarketplaces || {})['omega-local'] || {}).source, local, 'the user settings declare it');
  assert.strictEqual(settings.enabledPlugins['omega@omega-local'], true);
  assert.strictEqual(settings.enabledPlugins['omega@omega'], false);
  assert.ok(ran(fake.mutations(), ['marketplace', 'add', LOCAL_MANIFEST_PATH]), 'registered through the CLI add');
}

describe('claude-machine', () => {
  // ─── machinePluginState ──────────────────────────────────────────────────────
  test('machinePluginState: reads the installed version and whether the local copy is the default', async () => {
    const consumer = createMachine({ marketplaces: { omega: PUBLISHED }, installed: { 'omega@omega': '0.9.0' } });
    const state = await machinePluginState(on(consumer));
    assert.strictEqual(state.claude, true);
    assert.strictEqual(state.version, '0.9.0');
    assert.strictEqual(state.localDefault, false);

    const developer = createMachine({
      marketplaces: { omega: PUBLISHED, 'omega-local': { source: 'file', path: LOCAL_MANIFEST_PATH } },
      installed: { 'omega@omega': '0.9.0', 'omega@omega-local': '0.9.0' },
      enabled: { 'omega@omega': false },
    });
    assert.strictEqual((await machinePluginState(on(developer))).localDefault, true);
  });

  test('machinePluginState: a machine with claude and no plugin reports no version', async () => {
    const bare = createMachine({});
    const state = await machinePluginState(on(bare));
    assert.strictEqual(state.claude, true);
    assert.ok(state.version === null || state.version === undefined, `no install reads as no version, got ${state.version}`);
    assert.deepStrictEqual(bare.mutations(), [], 'reading the state changes nothing');
  });

  test('machinePluginState runs every call through execFn, the program named first', async () => {
    const fake = createMachine({ marketplaces: { omega: PUBLISHED }, installed: { 'omega@omega': '0.9.0' } });
    const files = [];
    const execFn = (file, args, options) => {
      files.push(file);
      return fake.exec(file, args, options);
    };

    await machinePluginState({ ...on(fake), execFn });

    assert.ok(files.length > 0, 'the machine was read through the injected runner');
    assert.ok(files.every((file) => file === 'claude'), JSON.stringify(files));
  });

  test('ensureMachinePlugin acts on the machine it is handed, without reading it again', async () => {
    const behind = createMachine({ marketplaces: { omega: PUBLISHED }, installed: { 'omega@omega': '1.3.9' }, published: '1.4.0' });
    const given = on(behind);
    const state = await machinePluginState(given);
    const read = behind.calls().length;

    await ensureMachinePlugin({ ...given, familyVersion: '1.4.0', machine: state });

    const after = behind.calls().slice(read);
    assert.strictEqual(after.length, 2, `only the two update commands: ${JSON.stringify(after)}`);
    assert.ok(ran(after, ['marketplace', 'update', 'omega']), 'the marketplace is refreshed');
    assert.ok(after.some((argv) => !argv.includes('marketplace') && ran([argv], ['update', 'omega@omega'])), 'the plugin is updated');
  });

  // ─── No claude ───────────────────────────────────────────────────────
  test('with claude not on the machine, the helper does nothing and reports no error', async () => {
    const none = createMachine({ missing: true });

    const given = on(none);
    assert.strictEqual((await machinePluginState(given)).claude, false);
    await ensureMachinePlugin({ ...given, familyVersion: '1.0.0' });
    await ensureLocalDefault({ ...given, monorepoRoot: MONOREPO });

    assert.deepStrictEqual(fs.readdirSync(none.configDir).filter((name) => name !== 'fake-claude.json'), [], 'nothing was written for a machine with no Claude Code');
  });

  // ─── Register and install ────────────────────────────────────────────
  test('an omega record that points at a folder is moved to GitHub', async () => {
    const old = createMachine({
      marketplaces: { omega: { source: 'directory', path: '/Users/someone/omega' } },
      installed: { 'omega@omega': '1.0.0' },
      published: '1.0.0',
    });

    await ensureMachinePlugin({ ...on(old), familyVersion: '1.0.0' });

    const record = old.state().records.omega.source;
    assert.strictEqual(record.source, 'github');
    assert.strictEqual(record.repo, 'Omega-JS-Stack/omega');
    assert.ok(ran(old.mutations(), ['marketplace', 'add', 'Omega-JS-Stack/omega']), 'one add re-points the name');
  });

  test('a machine with no plugin gets omega registered from GitHub and omega@omega installed for the user', async () => {
    const fresh = createMachine({ published: '1.0.0' });

    await ensureMachinePlugin({ ...on(fresh), familyVersion: '1.0.0' });

    const { records, installed, settings } = fresh.state();
    assert.deepStrictEqual([records.omega.source.source, records.omega.source.repo], ['github', 'Omega-JS-Stack/omega']);
    assert.strictEqual(installed['omega@omega'][0].scope, 'user');
    assert.strictEqual(settings.enabledPlugins['omega@omega'], true);
    const install = fresh.mutations().find((argv) => ran([argv], ['install', 'omega@omega']));
    assert.ok(install && userScoped(install), `installed for the user: ${JSON.stringify(fresh.mutations())}`);
  });

  test('a registered GitHub record with no install is installed, not re-added', async () => {
    const half = createMachine({ marketplaces: { omega: PUBLISHED }, published: '1.0.0' });

    await ensureMachinePlugin({ ...on(half), familyVersion: '1.0.0' });

    assert.strictEqual(half.state().installed['omega@omega'][0].scope, 'user');
    assert.strictEqual(ran(half.mutations(), ['marketplace', 'add']), false, 'a GitHub record is already right');
  });

  // ─── Updates follow releases ────────────────────────────────────────
  test('an installed plugin older than the brand\'s OMEGA gets the two update commands', async () => {
    const behind = createMachine({ marketplaces: { omega: PUBLISHED }, installed: { 'omega@omega': '1.3.9' }, published: '1.4.0' });

    await ensureMachinePlugin({ ...on(behind), familyVersion: '1.4.0' });

    const mutations = behind.mutations();
    assert.strictEqual(mutations.length, 2, JSON.stringify(mutations));
    assert.ok(ran(mutations, ['marketplace', 'update', 'omega']), 'the marketplace is refreshed');
    assert.ok(mutations.some((argv) => !argv.includes('marketplace') && ran([argv], ['update', 'omega@omega'])), 'the plugin is updated');
    assert.strictEqual(behind.state().installed['omega@omega'][0].version, '1.4.0');
  });

  test('an installed plugin equal to or newer than the brand\'s OMEGA runs no command', async () => {
    // 1.10.0 is newer than 1.9.0: versions compare by number, never as text
    for (const [installed, family] of [['1.4.0', '1.4.0'], ['1.5.0', '1.4.0'], ['1.10.0', '1.9.0']]) {
      const current = createMachine({ marketplaces: { omega: PUBLISHED }, installed: { 'omega@omega': installed }, published: installed });

      await ensureMachinePlugin({ ...on(current), familyVersion: family });

      assert.deepStrictEqual(current.mutations(), [], `installed ${installed}, family ${family}`);
    }
  });

  test('the developer switch turns the local copy on and the published one off, for the user', async () => {
    const consumer = createMachine({ marketplaces: { omega: PUBLISHED }, installed: { 'omega@omega': '1.0.0' } });

    await ensureLocalDefault({ ...on(consumer), monorepoRoot: MONOREPO });

    assertLocalDefault(consumer);
    assert.ok(consumer.mutations().every(userScoped), 'every change is for the user, never a project');
  });

  test('the developer switch makes the local copy the default on a machine with no plugin at all', async () => {
    const bare = createMachine({});

    await ensureLocalDefault({ ...on(bare), monorepoRoot: MONOREPO });

    assertLocalDefault(bare);
  });

  test('a second developer switch on the same machine adds nothing and changes nothing', async () => {
    const developer = createMachine({ marketplaces: { omega: PUBLISHED }, installed: { 'omega@omega': '1.0.0' } });
    await ensureLocalDefault({ ...on(developer), monorepoRoot: MONOREPO });
    const before = JSON.stringify(developer.state());
    const settled = developer.mutations().length;

    await ensureLocalDefault({ ...on(developer), monorepoRoot: MONOREPO });

    assert.strictEqual(JSON.stringify(developer.state()), before);
    assert.deepStrictEqual(developer.mutations().slice(settled), [], 'no add and no other command on a machine already switched');
    assertLocalDefault(developer);
  });

  test('the developer switch heals an omega record that points at a folder: removed, then added from GitHub', async () => {
    const old = createMachine({
      marketplaces: { omega: { source: 'directory', path: '/Users/someone/omega' } },
      installed: { 'omega@omega': '1.0.0' },
    });

    await ensureLocalDefault({ ...on(old), monorepoRoot: MONOREPO });

    // The fake refuses a GitHub add over a folder declaration, as the real CLI does, so this passing proves the remove
    const { records, settings } = old.state();
    assert.deepStrictEqual([records.omega.source.source, records.omega.source.repo], ['github', 'Omega-JS-Stack/omega']);
    assert.strictEqual(settings.extraKnownMarketplaces.omega.source.source, 'github');
    assert.ok(ran(old.mutations(), ['marketplace', 'remove', 'omega']), 'the folder record is removed first');
    assertLocalDefault(old);
  });

  test('a claude failure in the developer switch is a warning, never a throw', async (t) => {
    const broken = createMachine({ failing: [['marketplace', 'add']] });
    const lines = captureConsole(t, ['log', 'warn', 'error']);
    const result = await ensureLocalDefault({ ...on(broken), monorepoRoot: MONOREPO });

    assert.ok(ran(broken.calls(), ['marketplace', 'add']), 'the add was tried');
    assert.match(`${lines.join('\n')}\n${JSON.stringify(result)}`, /fails "marketplace add"|warn/i, 'the failure is reported, not swallowed');
  });
});
