/**
 * `omega i local` / `omega i live` at a brand root: the link flip runs ONCE for
 * the whole brand, handed the brand root, and never writes the user's own Claude
 * settings. Devkit's two flips are stubbed at their module boundary
 * (commands/dev/boot-sequence.test.js's pattern), because the real ones run an npm install; the stubs
 * leave the manager link the real ones leave, and their own behavior is
 * devkit's commands/install/local-linking.test.js. `claude` is a fake machine (test/lib/fake-claude.js).
 */
const assert = require('node:assert/strict');
const { describe, test, mkTmp, captureConsole, stubModule } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');

// A call that missed its `env` reaches no real `claude` or `gh`, and no real ~/.claude
require('../lib/machine-floor.js');

const { createMachine } = require('../lib/fake-claude.js');

const MONOREPO = path.join(__dirname, '..', '..', '..', '..');

const managerLink = (dir) => path.join(dir, 'node_modules', '@omega.js', 'manager');

const calls = [];
stubModule(require.resolve('@omega.js/devkit/local'), {
  ...require('@omega.js/devkit/local'),
  resolveMonorepoRoot: () => MONOREPO,
  linkLocalPackages: async (options) => {
    calls.push({ fn: 'link', ...options });
    if (!options.dryRun) {
      fs.mkdirSync(path.dirname(managerLink(options.dir)), { recursive: true });
      fs.rmSync(managerLink(options.dir), { recursive: true, force: true });
      fs.symlinkSync(path.join(MONOREPO, 'packages', 'manager'), managerLink(options.dir));
    }
    return [{ action: 'link' }];
  },
  restoreRegistrySpecs: async (options) => {
    calls.push({ fn: 'restore', ...options });
    if (!options.dryRun) {
      fs.rmSync(managerLink(options.dir), { recursive: true, force: true });
      fs.mkdirSync(managerLink(options.dir), { recursive: true });
      fs.writeFileSync(path.join(managerLink(options.dir), 'package.json'), JSON.stringify({ name: '@omega.js/manager', version: '1.0.0' }));
    }
    return [{ action: 'flip' }];
  },
});

const { parseArgv } = require('@omega.js/devkit/argv');
const Main = require('../../src/cli.js');
const { BOOLEAN_FLAGS } = require('../../src/cli-run.js');

/** A brand root with one web target, declaring the manager the way onboarding scaffolds it. */
function stageBrand() {
  const root = mkTmp('mgr-install-');
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'fixture-brand', private: true, devDependencies: { '@omega.js/manager': '1.0.0' } }));
  fs.mkdirSync(path.join(root, 'config'), { recursive: true });
  fs.writeFileSync(path.join(root, 'config', 'omega.json5'), '{ brand: { id: "fixture-brand" }, targets: { web: { type: "web" } } }\n');
  fs.mkdirSync(path.join(root, 'targets', 'web'), { recursive: true });
  fs.writeFileSync(path.join(root, 'targets', 'web', 'package.json'), JSON.stringify({ name: 'web', dependencies: { '@omega.js/web': '*' } }));
  return root;
}

const PUBLISHED_INSTALLED = {
  marketplaces: { omega: { source: 'github', repo: 'omegajs-dev/omega' } },
  installed: { 'omega@omega': '999.0.0' },
};
const CHECKOUT_INSTALLED = {
  marketplaces: { omega: { source: 'directory', path: '/Users/someone/omega' } },
  installed: { 'omega@omega': '999.0.0' },
};

/**
 * Run `omega <args>` through the manager's router from `cwd` on the fake machine
 * `fake` (by default one with the published plugin installed), the case <t>'s output captured.
 */
async function omega(t, cwd, args, fake = createMachine(PUBLISHED_INSTALLED)) {
  calls.length = 0;
  const cwd0 = process.cwd();
  const lines = captureConsole(t, ['log', 'error']);
  process.chdir(cwd);
  try {
    const exitCode = await new Main().process({ ...parseArgv(args, { booleans: BOOLEAN_FLAGS }), env: fake.claudeOnPath() });
    return { lines: lines.join('\n'), exitCode };
  } finally {
    process.chdir(cwd0);
  }
}

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

/** The user settings file's bytes, or null when the machine has none. */
const userSettings = (fake) => {
  const file = path.join(fake.configDir, 'settings.json');
  return fs.existsSync(file) ? fs.readFileSync(file) : null;
};

describe('install-command', () => {
  test('omega i live at the brand root restores registry specs once, from the brand root', async (t) => {
    const root = stageBrand();
    await omega(t, root, ['i', 'live']);

    assert.strictEqual(calls.length, 1);
    assert.strictEqual(calls[0].fn, 'restore');
    assert.strictEqual(calls[0].dir, root);
    assert.strictEqual(calls[0].dryRun, false);
  });

  test('omega i local at the brand root links the whole tree once, from the brand root', async (t) => {
    const root = stageBrand();
    await omega(t, root, ['install', 'local']);

    assert.strictEqual(calls.length, 1);
    assert.strictEqual(calls[0].fn, 'link');
    assert.strictEqual(calls[0].dir, root);
    assert.strictEqual(calls[0].monorepoRoot, MONOREPO);
  });

  for (const [label, seed] of [['the published copy', PUBLISHED_INSTALLED], ['omega pointed at a checkout', CHECKOUT_INSTALLED], ['no plugin yet', {}]]) {
    test(`omega i local on a machine with ${label} leaves the user settings byte for byte`, async (t) => {
      const fake = createMachine(seed);
      const before = userSettings(fake);
      await omega(t, stageBrand(), ['i', 'local'], fake);

      assert.deepStrictEqual(userSettings(fake), before);
    });
  }

  test('omega i local then omega i live leave the brand naming omega@omega alone, with no private omega entry', async (t) => {
    const fake = createMachine(PUBLISHED_INSTALLED);
    const root = stageBrand();
    const committed = path.join(root, '.claude', 'settings.json');
    const privateFile = path.join(root, '.claude', 'settings.local.json');

    for (const kind of ['local', 'live']) {
      await omega(t, root, ['i', kind], fake);
      assert.deepStrictEqual(readJson(committed), { enabledPlugins: { 'omega@omega': true } }, `after omega i ${kind}`);
      assert.strictEqual(fs.existsSync(privateFile), false, `after omega i ${kind}`);
    }
  });

  test('--dry-run reaches the flip as its plan-only switch, and writes no settings and changes no machine', async (t) => {
    const fake = createMachine(PUBLISHED_INSTALLED);
    const root = stageBrand();
    const { lines } = await omega(t, root, ['i', 'live', '--dry-run'], fake);

    assert.strictEqual(calls[0].dryRun, true);
    assert.match(lines, /Would restore 1 spec\(s\)/);
    assert.strictEqual(fs.existsSync(path.join(root, '.claude')), false);

    await omega(t, root, ['i', 'local', '--dry-run'], fake);
    assert.strictEqual(fs.existsSync(path.join(root, '.claude')), false);
    assert.deepStrictEqual(fake.mutations(), []);
  });

  test('an unknown kind refuses, naming both spellings, and flips nothing', async (t) => {
    const root = stageBrand();
    const { lines, exitCode } = await omega(t, root, ['i', 'lcoal']);

    assert.strictEqual(calls.length, 0);
    assert.strictEqual(exitCode, 1);
    assert.match(lines, /Unknown install kind "lcoal": `omega i` takes local \(local, l, dev, d, development\) or live/);
  });
});
