// Tests for src/lib/claude-machine.js: the machine-wide half of the plugin
// delivery. A machine with no `omega` marketplace gets it from GitHub and the
// plugin installed for the user; a machine that has one keeps it, wherever it
// points; an install behind the brand's OMEGA is updated. Every call into
// `claude` goes through the injected execFn: a fake machine in a throwaway
// config folder (test/lib/fake-claude.js), never the real ~/.claude.

const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');
const fs = require('node:fs');

// A call that missed its `env` writes the user settings to a temp folder, never the real ~/.claude
require('../../lib/machine-floor.js');

const { machinePluginState, ensureMachinePlugin } = require('../../../src/lib/claude-machine.js');
const { createMachine } = require('../../lib/fake-claude.js');

const PUBLISHED = { source: 'github', repo: 'omegajs-dev/omega' };

// The records a machine may already hold under `omega`, none of them omega's to move
const OTHER_SOURCES = {
  'a directory source': { source: 'directory', path: '/Users/someone/omega' },
  'the old-name GitHub source': { source: 'github', repo: 'Omega-JS-Stack/omega' },
  'a file source': { source: 'file', path: '/Users/someone/omega/.claude-plugin/marketplace.json' },
  'another GitHub fork': { source: 'github', repo: 'someone/omega' },
};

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

describe('claude-machine', () => {
  // ─── machinePluginState ──────────────────────────────────────────────────────
  test('machinePluginState: reads the installed version of omega@omega', async () => {
    const consumer = createMachine({ marketplaces: { omega: PUBLISHED }, installed: { 'omega@omega': '0.9.0' } });
    const state = await machinePluginState(on(consumer));
    assert.strictEqual(state.claude, true);
    assert.strictEqual(state.version, '0.9.0');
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

    assert.deepStrictEqual(fs.readdirSync(none.configDir).filter((name) => name !== 'fake-claude.json'), [], 'nothing was written for a machine with no Claude Code');
  });

  // ─── Register and install ────────────────────────────────────────────
  test('a machine with no omega marketplace gets one add from GitHub, then omega@omega installed for the user', async () => {
    const fresh = createMachine({ published: '1.0.0' });

    await ensureMachinePlugin({ ...on(fresh), familyVersion: '1.0.0' });

    const { records, installed, settings } = fresh.state();
    assert.deepStrictEqual([records.omega.source.source, records.omega.source.repo], ['github', 'omegajs-dev/omega']);
    assert.strictEqual(installed['omega@omega'][0].scope, 'user');
    assert.strictEqual(settings.enabledPlugins['omega@omega'], true);

    const mutations = fresh.mutations();
    const adds = mutations.flatMap((argv, at) => (ran([argv], ['marketplace', 'add']) ? [at] : []));
    const install = mutations.findIndex((argv) => ran([argv], ['install', 'omega@omega']));
    assert.strictEqual(adds.length, 1, `one add: ${JSON.stringify(mutations)}`);
    assert.ok(ran([mutations[adds[0]]], ['marketplace', 'add', 'omegajs-dev/omega']), `the add names GitHub: ${JSON.stringify(mutations)}`);
    assert.ok(install > adds[0], `the install follows the add: ${JSON.stringify(mutations)}`);
    assert.ok(userScoped(mutations[install]), `installed for the user: ${JSON.stringify(mutations)}`);
  });

  test('a registered GitHub record with no install is installed, not re-added', async () => {
    const half = createMachine({ marketplaces: { omega: PUBLISHED }, published: '1.0.0' });

    await ensureMachinePlugin({ ...on(half), familyVersion: '1.0.0' });

    assert.strictEqual(half.state().installed['omega@omega'][0].scope, 'user');
    assert.strictEqual(ran(half.mutations(), ['marketplace', 'add']), false, 'a GitHub record is already right');
  });

  for (const [label, source] of Object.entries(OTHER_SOURCES)) {
    test(`a machine whose omega is ${label} keeps it: no add, no remove, no move, run after run`, async () => {
      const own = createMachine({ marketplaces: { omega: source }, installed: { 'omega@omega': '1.0.0' }, published: '1.0.0' });
      const before = JSON.stringify(own.state());

      await ensureMachinePlugin({ ...on(own), familyVersion: '1.0.0' });
      await ensureMachinePlugin({ ...on(own), familyVersion: '1.0.0' });

      assert.deepStrictEqual(own.mutations(), [], 'nothing ran that changes the machine');
      assert.strictEqual(JSON.stringify(own.state()), before, 'the record, the user settings and the install are as they were');
    });
  }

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
});
