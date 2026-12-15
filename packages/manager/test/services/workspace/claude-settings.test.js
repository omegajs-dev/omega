// Tests for src/lib/claude-settings.js + the workspace `claude-settings`
// ensure op: the brand half of the plugin delivery. Every brand's committed
// .claude/settings.json turns on `omega@omega` and declares no marketplace, so a
// session in a brand never moves the machine's own `omega` record; the private
// .claude/settings.local.json gets no omega entry. Keys an older writer left in
// either file are taken out, and only the omega keys are ever touched. Real files, no mocks.

const assert = require('node:assert/strict');
const { describe, test, mkTmp, applyEnv, writeLinkedTree, captureConsole } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');
const jetpack = require('fs-jetpack');
const { writeJson } = require('@omega.js/devkit/write-json');

// A call that missed its `env` reaches no real `claude` or `gh`, and no real ~/.claude
require('../../lib/machine-floor.js');

const claudeSettings = require('../../../src/lib/claude-settings.js');
const claudeSettingsOp = require('../../../src/services/workspace/ensure/claude-settings.js');
const { createMachine } = require('../../lib/fake-claude.js');

const { ensureClaudeSettings } = claudeSettings;

// Anything here that reaches for `claude` reaches a fake machine that already
// has the plugin, never the real ~/.claude.
const PATH_MACHINE = createMachine({
  marketplaces: { omega: { source: 'github', repo: 'omegajs-dev/omega' } },
  installed: { 'omega@omega': '999.0.0' },
});
const { CLAUDE_CONFIG_DIR, PATH } = PATH_MACHINE.claudeOnPath();
applyEnv({ CLAUDE_CONFIG_DIR, PATH });

const MONOREPO = path.join(__dirname, '..', '..', '..', '..', '..');
const COMMITTED = path.join('.claude', 'settings.json');
const PRIVATE = path.join('.claude', 'settings.local.json');
const HINT = 'Claude plugin not installed on this machine. Run: claude plugin marketplace add omegajs-dev/omega && claude plugin install omega@omega';

// What an older writer left: the committed file declared omega from GitHub and
// turned the checkout's copy off; a linked brand's private file turned it on.
const OLD_COMMITTED = {
  extraKnownMarketplaces: {
    omega: { source: { source: 'github', repo: 'omegajs-dev/omega', sparsePaths: ['.claude-plugin', 'agent-plugins/claude'] }, autoUpdate: true },
  },
  enabledPlugins: { 'omega@omega': true, 'omega@omega-local': false },
};
const OLD_PRIVATE = {
  extraKnownMarketplaces: { 'omega-local': { source: { source: 'file', path: '/Users/someone/omega/.claude-plugin/marketplace.json' } } },
  enabledPlugins: { 'omega@omega-local': true, 'omega@omega': false },
};

// The root manifest onboarding scaffolds: the manager is a declared dependency,
// which is what devkit reads to tell a linked brand from a live one.
function brandRoot(links = {}) {
  return writeLinkedTree({
    'package.json': JSON.stringify({ name: 'a-brand', private: true, devDependencies: { '@omega.js/manager': '1.0.0' } }),
  }, 'omega-claude-settings-', links);
}

// A brand on a published install: its manager is a plain folder in node_modules.
function liveBrand() {
  const dir = brandRoot();
  const manager = path.join(dir, 'node_modules', '@omega.js', 'manager');
  fs.mkdirSync(manager, { recursive: true });
  fs.writeFileSync(path.join(manager, 'package.json'), JSON.stringify({ name: '@omega.js/manager', version: '1.0.0' }));
  return dir;
}

// A brand after `omega i local`: its manager is a link into this monorepo.
function linkedBrand() {
  return brandRoot({ '@omega.js/manager': path.join(MONOREPO, 'packages', 'manager') });
}

const read = (dir, file) => JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));

/** The committed file's omega keys: omega@omega on, and nothing else omega's. */
function assertOmegaOn(settings) {
  assert.strictEqual(settings.enabledPlugins['omega@omega'], true);
  assert.strictEqual('omega@omega-local' in settings.enabledPlugins, false, `no second copy is named: ${JSON.stringify(settings)}`);
  const declared = settings.extraKnownMarketplaces || {};
  assert.strictEqual('omega' in declared, false, `a brand declares no omega marketplace: ${JSON.stringify(settings)}`);
  assert.strictEqual('omega-local' in declared, false, `a brand declares no omega marketplace: ${JSON.stringify(settings)}`);
}

/** A private file holds no omega entry, when it is there at all. */
function assertNoPrivateOmega(dir) {
  if (!fs.existsSync(path.join(dir, PRIVATE))) return;
  const settings = read(dir, PRIVATE);
  const omegaKeys = [...Object.keys(settings.extraKnownMarketplaces || {}), ...Object.keys(settings.enabledPlugins || {})]
    .filter((key) => key.startsWith('omega'));
  assert.deepStrictEqual(omegaKeys, [], `the private file names no omega key: ${JSON.stringify(settings)}`);
}

// ─── The machine, from the manage walk ───────────────────────────────────────

/** Run the op with its console lines captured, against a fake machine for this test. */
async function opOnMachine(t, seed, options = {}) {
  const machine = createMachine(seed);
  const dir = liveBrand();
  const lines = captureConsole(t);
  await claudeSettingsOp({ brandRoot: dir, brand: { id: 'fixture', config: {} }, options: { env: machine.claudeOnPath(), ...options } });
  return { machine, dir, lines: lines.join('\n') };
}

// The three reads one walk makes of the machine, as the words after `claude`
const MACHINE_READS = ['--version', 'plugin marketplace list --json', 'plugin list --json'];
const sortedCalls = (calls) => calls.map((argv) => argv.join(' ')).sort();

const ON_GITHUB = { omega: { source: 'github', repo: 'omegajs-dev/omega' } };

describe('claude-settings', () => {
  // ─── The names ───────────────────────────────────────────────────────────────
  test('claude-settings: the plugin, its marketplace, its GitHub home and the committed file', () => {
    assert.strictEqual(claudeSettings.MARKETPLACE_NAME, 'omega');
    assert.strictEqual(claudeSettings.PLUGIN_ID, 'omega@omega');
    assert.strictEqual(claudeSettings.PLUGIN_REPO, 'omegajs-dev/omega');
    assert.strictEqual(claudeSettings.SETTINGS_FILE, '.claude/settings.json');
  });

  // ─── The committed file ──────────────────────────────────────────────────────
  test('a brand with no settings file gets omega@omega on and nothing else', () => {
    const dir = liveBrand();

    assert.strictEqual(ensureClaudeSettings(dir).committed, 'created');
    assert.deepStrictEqual(read(dir, COMMITTED), { enabledPlugins: { 'omega@omega': true } });
    assert.strictEqual(fs.existsSync(path.join(dir, PRIVATE)), false, 'a live brand gets no private file');
  });

  test('a brand with no install at all still gets the committed settings file', () => {
    const dir = mkTmp('omega-claude-settings-');

    assert.strictEqual(ensureClaudeSettings(dir).committed, 'created');
    assert.deepStrictEqual(read(dir, COMMITTED), { enabledPlugins: { 'omega@omega': true } });
  });

  test('a committed file an older writer left loses its omega marketplace and second copy, every other key kept', () => {
    const dir = liveBrand();
    writeJson(path.join(dir, COMMITTED), {
      permissions: { allow: ['Bash(npm test)'] },
      extraKnownMarketplaces: { ...OLD_COMMITTED.extraKnownMarketplaces, other: { source: { source: 'github', repo: 'someone/plugins' } } },
      enabledPlugins: { ...OLD_COMMITTED.enabledPlugins, 'other@other': true },
    });

    assert.strictEqual(ensureClaudeSettings(dir).committed, 'healed');

    const settings = read(dir, COMMITTED);
    assertOmegaOn(settings);
    assert.deepStrictEqual(settings.permissions, { allow: ['Bash(npm test)'] });
    assert.deepStrictEqual(settings.extraKnownMarketplaces.other, { source: { source: 'github', repo: 'someone/plugins' } });
    assert.strictEqual(settings.enabledPlugins['other@other'], true);
  });

  test('a published copy left disabled by hand is turned back on', () => {
    const dir = liveBrand();
    writeJson(path.join(dir, COMMITTED), { model: 'x', enabledPlugins: { 'omega@omega': false } });

    assert.strictEqual(ensureClaudeSettings(dir).committed, 'healed');
    assertOmegaOn(read(dir, COMMITTED));
    assert.strictEqual(read(dir, COMMITTED).model, 'x');
  });

  test('omega under a marketplace that also serves another plugin goes, and that marketplace stays', () => {
    const dir = liveBrand();
    const acme = { source: { source: 'github', repo: 'acme/plugins' } };
    writeJson(path.join(dir, COMMITTED), {
      extraKnownMarketplaces: { acme },
      enabledPlugins: { 'omega@acme': true, 'foo@acme': true },
    });

    assert.strictEqual(ensureClaudeSettings(dir).committed, 'healed');
    assert.deepStrictEqual(read(dir, COMMITTED), {
      extraKnownMarketplaces: { acme },
      enabledPlugins: { 'foo@acme': true, 'omega@omega': true },
    });
  });

  // ─── The private file ────────────────────────────────────────────────────────
  test('a linked brand gets the same committed file and no private file', () => {
    const dir = linkedBrand();

    assert.strictEqual(ensureClaudeSettings(dir).committed, 'created');
    assert.deepStrictEqual(read(dir, COMMITTED), { enabledPlugins: { 'omega@omega': true } });
    assert.strictEqual(fs.existsSync(path.join(dir, PRIVATE)), false, 'the private file gets no omega entry');
  });

  for (const [label, makeBrand] of [['a linked brand', linkedBrand], ['a live brand', liveBrand]]) {
    test(`${label}'s private file loses the omega keys an older writer left, and its other keys stay`, () => {
      const dir = makeBrand();
      writeJson(path.join(dir, PRIVATE), {
        permissions: { allow: ['Bash(ls)'] },
        extraKnownMarketplaces: { ...OLD_PRIVATE.extraKnownMarketplaces, mine: { source: { source: 'directory', path: '/somewhere' } } },
        enabledPlugins: { ...OLD_PRIVATE.enabledPlugins, 'mine@mine': true },
      });

      ensureClaudeSettings(dir);

      const settings = read(dir, PRIVATE);
      assertNoPrivateOmega(dir);
      assert.deepStrictEqual(settings.permissions, { allow: ['Bash(ls)'] });
      assert.deepStrictEqual(settings.extraKnownMarketplaces.mine, { source: { source: 'directory', path: '/somewhere' } });
      assert.strictEqual(settings.enabledPlugins['mine@mine'], true);
    });
  }

  test('a private settings file with no omega keys is left untouched', () => {
    for (const dir of [liveBrand(), linkedBrand()]) {
      jetpack.write(path.join(dir, PRIVATE), '{ "permissions": { "allow": [] } }\n');

      ensureClaudeSettings(dir);
      assert.strictEqual(fs.readFileSync(path.join(dir, PRIVATE), 'utf8'), '{ "permissions": { "allow": [] } }\n');
    }
  });

  // ─── Unreadable files ────────────────────────────────────────────────────────
  test('a committed settings file that is not JSON is reported invalid and never written', () => {
    const dir = liveBrand();
    jetpack.write(path.join(dir, COMMITTED), '{ not json');

    assert.strictEqual(ensureClaudeSettings(dir).committed, 'invalid');
    assert.strictEqual(fs.readFileSync(path.join(dir, COMMITTED), 'utf8'), '{ not json');
  });

  test('a private settings file that is not JSON is never written or deleted', () => {
    for (const dir of [liveBrand(), linkedBrand()]) {
      jetpack.write(path.join(dir, PRIVATE), 'nope');

      ensureClaudeSettings(dir);
      assert.strictEqual(fs.readFileSync(path.join(dir, PRIVATE), 'utf8'), 'nope');
    }
  });

  // ─── Idempotence and the dry run ─────────────────────────────────────────────
  test('a second run writes no file: on a new brand, a linked one, and one an older writer left', () => {
    const past = new Date('2020-01-01T00:00:00Z');
    const healed = linkedBrand();
    writeJson(path.join(healed, COMMITTED), { model: 'x', ...OLD_COMMITTED });
    writeJson(path.join(healed, PRIVATE), { permissions: { allow: ['Bash(ls)'] }, ...OLD_PRIVATE });

    for (const dir of [liveBrand(), linkedBrand(), healed]) {
      ensureClaudeSettings(dir);
      const written = [COMMITTED, PRIVATE].filter((file) => fs.existsSync(path.join(dir, file)));
      const bytes = written.map((file) => fs.readFileSync(path.join(dir, file), 'utf8'));
      for (const file of written) fs.utimesSync(path.join(dir, file), past, past);

      assert.strictEqual(ensureClaudeSettings(dir).committed, 'present');
      assert.deepStrictEqual([COMMITTED, PRIVATE].filter((file) => fs.existsSync(path.join(dir, file))), written, 'no file came or went');
      written.forEach((file, at) => {
        assert.strictEqual(fs.statSync(path.join(dir, file)).mtime.getTime(), past.getTime(), `${file} was rewritten`);
        assert.strictEqual(fs.readFileSync(path.join(dir, file), 'utf8'), bytes[at]);
      });
    }
  });

  test('ensureClaudeSettings: a dry run returns the verdicts and writes nothing', () => {
    const dir = linkedBrand();

    assert.strictEqual(ensureClaudeSettings(dir, { dryRun: true }).committed, 'created');
    assert.strictEqual(fs.existsSync(path.join(dir, '.claude')), false);
  });

  // ─── The workspace ensure op ─────────────────────────────────────────────────
  test('claude-settings op is registered in the workspace OPERATIONS', () => {
    const { OPERATIONS } = require('../../../src/config.js');
    assert.ok(OPERATIONS.workspace.some((op) => op.name === 'claude-settings' && op.ensure === true));
  });

  test('claude-settings: the op writes the committed file for a linked brand, then is a no-op', async () => {
    const dir = linkedBrand();
    const context = { brandRoot: dir, brand: { id: 'fixture', config: {} } };

    assert.notStrictEqual(await claudeSettingsOp(context), null);
    assert.deepStrictEqual(read(dir, COMMITTED), { enabledPlugins: { 'omega@omega': true } });
    assert.strictEqual(fs.existsSync(path.join(dir, PRIVATE)), false);

    assert.strictEqual(await claudeSettingsOp(context), null, 'a second run has nothing to say');
  });

  test('claude-settings: the op warns on an unreadable file', async () => {
    const dir = liveBrand();
    jetpack.write(path.join(dir, COMMITTED), 'nope');

    const result = await claudeSettingsOp({ brandRoot: dir, brand: { id: 'fixture', config: {} } });
    assert.strictEqual(result.status, 'warned');
    assert.strictEqual(fs.readFileSync(path.join(dir, COMMITTED), 'utf8'), 'nope');
  });

  test('the op under --dry-run plans the writes and writes nothing', async () => {
    const dir = linkedBrand();
    const result = await claudeSettingsOp({ brandRoot: dir, brand: { id: 'fixture', config: {} }, options: { dryRun: true } });

    assert.match(JSON.stringify(result.output), /planned/);
    assert.strictEqual(fs.existsSync(path.join(dir, '.claude')), false);
  });

  test('manage runs the two update commands when the installed plugin is older than the brand\'s OMEGA', async (t) => {
    const { machine } = await opOnMachine(t, { marketplaces: ON_GITHUB, installed: { 'omega@omega': '0.0.1' }, published: '999.0.0' });

    const mutations = machine.mutations();
    assert.strictEqual(mutations.length, 2, JSON.stringify(mutations));
    assert.ok(mutations.some((argv) => argv.join(' ').includes('marketplace update omega')));
    assert.ok(mutations.some((argv) => !argv.includes('marketplace') && argv.includes('update') && argv.includes('omega@omega')));
  });

  test('manage runs no command when the installed plugin is equal or newer', async (t) => {
    const { machine } = await opOnMachine(t, { marketplaces: ON_GITHUB, installed: { 'omega@omega': '999.0.0' } });
    assert.deepStrictEqual(machine.mutations(), []);
  });

  test('manage says in one line when the plugin is not installed, and never installs it unasked', async (t) => {
    const { machine, lines } = await opOnMachine(t, {});

    assert.ok(lines.includes(HINT), lines);
    assert.deepStrictEqual(machine.mutations(), []);
  });

  for (const [label, marketplaces] of [['GitHub', ON_GITHUB], ['folder', { omega: { source: 'directory', path: '/somewhere/omega' } }]]) {
    test(`a machine with a ${label} omega record and no install is told only the install command`, async (t) => {
      const { machine, lines } = await opOnMachine(t, { marketplaces });

      assert.ok(lines.includes('Claude plugin not installed on this machine. Run: claude plugin install omega@omega'), lines);
      assert.ok(!lines.includes('marketplace add'), lines);
      assert.deepStrictEqual(machine.mutations(), []);
    });
  }

  test('the op runs claude through the runner the manage context injects, never the one on PATH', async () => {
    const injected = createMachine({ marketplaces: ON_GITHUB, installed: { 'omega@omega': '0.0.1' }, published: '999.0.0' });
    const onPath = PATH_MACHINE.calls().length;

    await claudeSettingsOp({ brandRoot: liveBrand(), brand: { id: 'fixture', config: {} }, execFn: injected.exec });

    assert.strictEqual(injected.mutations().length, 2, `the injected runner ran the update: ${JSON.stringify(injected.calls())}`);
    assert.strictEqual(PATH_MACHINE.calls().length, onPath, 'nothing reached the claude on PATH');
  });

  // ─── The machine check is the full walk's, and one walk reads it once ───────
  test('the boot lane writes the settings file and never runs claude', async (t) => {
    const { machine, dir } = await opOnMachine(t, { marketplaces: ON_GITHUB, installed: { 'omega@omega': '0.0.1' }, published: '999.0.0' }, { lane: 'boot' });

    assertOmegaOn(read(dir, COMMITTED));
    assert.deepStrictEqual(machine.calls(), [], 'npm start spawns no claude at all');
  });

  test('a full walk on a current plugin reads the machine once: three calls, no mutation', async (t) => {
    const { machine } = await opOnMachine(t, { marketplaces: ON_GITHUB, installed: { 'omega@omega': '999.0.0' } });

    assert.deepStrictEqual(sortedCalls(machine.calls()), [...MACHINE_READS].sort());
    assert.deepStrictEqual(machine.mutations(), []);
  });

  test('a full walk on a plugin behind the family version reads once, then runs the two updates', async (t) => {
    const { machine } = await opOnMachine(t, { marketplaces: ON_GITHUB, installed: { 'omega@omega': '0.0.1' }, published: '999.0.0' });

    const calls = machine.calls();
    assert.strictEqual(calls.length, 5, JSON.stringify(calls));
    assert.deepStrictEqual(sortedCalls(calls.slice(0, 3)), [...MACHINE_READS].sort(), 'the three reads come first, once');
    const updates = calls.slice(3).map((argv) => argv.join(' '));
    assert.ok(updates.some((line) => line.includes('marketplace update omega')), updates.join(' | '));
    assert.ok(updates.some((line) => !line.includes('marketplace') && line.includes('update') && line.includes('omega@omega')), updates.join(' | '));
  });

  test('a full walk with no plugin installed prints the install hint off one read of the machine', async (t) => {
    const { machine, lines } = await opOnMachine(t, {});

    assert.ok(lines.includes(HINT), lines);
    assert.deepStrictEqual(sortedCalls(machine.calls()), [...MACHINE_READS].sort());
  });

  test('a dry run never runs claude', async (t) => {
    const { machine } = await opOnMachine(t, { marketplaces: ON_GITHUB, installed: { 'omega@omega': '0.0.1' }, published: '999.0.0' }, { dryRun: true });

    assert.deepStrictEqual(machine.calls(), []);
  });
});
