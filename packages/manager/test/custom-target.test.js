/**
 * Custom targets (#603) — a brand target the framework does not own (a Render
 * API, a worker, a script), declared `targets.<name>: { type: 'custom' }` and
 * driven ENTIRELY by its own package.json scripts.
 *
 * What the contract promises, and what these tests hold it to:
 *   - config accepts any key whose entry declares `type: 'custom'`, and an
 *     entry with no type at all is an error (#886);
 *   - the manager runs a verb through the target's script and skips loudly when
 *     the script is absent (the one lane, `resolveTargetRun`);
 *   - every framework service op skips custom targets — except the workspace
 *     service (which recognizes the dir instead of warning it unmapped);
 *   - brand-root `omega dev` boots the custom target's `start` in the same
 *     terminal fan-out.
 *
 * The brand-root `omega build` / `omega clean` fan-outs — verb order over every
 * target type, and the loud skip in a real run — are build-clean-command.test.js.
 * Nothing here spawns a real script.
 */
const { describe, test } = require('@omega.js/devkit/test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const jetpack = require('fs-jetpack');

const { validateConfig } = require('@omega.js/config/validate');
const { customTargetNames, targetScripts } = require('../src/lib/custom-target.js');
const { discoverTargets } = require('../src/lib/brand.js');
const { resolveTargetRun, resolveTargetScaffold } = require('../src/lib/framework-bin.js');
const ensureStructure = require('../src/services/workspace/ensure/structure.js');
const { selectDevTargets } = require('../src/commands/dev.js');
const { selectTargets } = require('../src/commands/deploy.js');

const BASE = { brand: { id: 'b', name: 'B', url: 'https://b.test' } };

/**
 * A brand monorepo on disk with a website target and a custom `api` target
 * whose package.json carries `scripts`.
 */
function makeBrand({ scripts = {}, targets = { web: { type: 'web' }, api: { type: 'custom' } }, dirs = ['web', 'api'] } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'omega-custom-'));
  jetpack.write(join(root, 'config', 'omega.json5'), JSON.stringify({ ...BASE, targets }, null, 2));
  jetpack.write(join(root, 'package.json'), { name: 'b', workspaces: ['targets/*'] });

  for (const dir of dirs) {
    jetpack.write(join(root, 'targets', dir, 'package.json'), {
      name: dir,
      ...(dir === 'web' ? { dependencies: { '@omega.js/web': '*' } } : { scripts }),
    });
  }

  return root;
}

describe('custom-target', () => {
  // ─── config: the target type ─────────────────────────────────────────────────
  test('config: targets.<name> with type custom is a valid target key', () => {
    const { errors } = validateConfig({ ...BASE, targets: { web: { type: 'web' }, api: { type: 'custom' } } });
    assert.deepStrictEqual(errors, []);
  });

  test('config: a second custom target is a sibling KEY, never an array (#886)', () => {
    const { errors } = validateConfig({
      ...BASE,
      targets: { api: { type: 'custom' }, worker: { type: 'custom' } },
    });
    assert.deepStrictEqual(errors, []);
  });

  test('config: a target key WITHOUT a type is an error naming the key', () => {
    const { errors } = validateConfig({ ...BASE, targets: { api: {} } });
    assert.strictEqual(errors.length, 1);
    assert.match(errors[0], /config\.targets\.api/);
    assert.match(errors[0], /type/);
  });

  // ─── discovery ───────────────────────────────────────────────────────────────
  test('custom-target: the declared names come off the config, and the name IS the dir', () => {
    const config = { ...BASE, targets: { web: { type: 'web' }, api: { type: 'custom' }, nightly: { type: 'custom' } } };

    assert.deepStrictEqual(customTargetNames(config), ['api', 'nightly']);
  });

  test('custom-target: discoverTargets marks the dir custom instead of leaving it unmapped', () => {
    const root = makeBrand();
    try {
      const found = discoverTargets(root);
      const api = found.find((entry) => entry.name === 'api');

      assert.strictEqual(api.custom, true);
      // `target` stays null so every existing framework-service filter
      // (`entry.target`) skips it by construction
      assert.strictEqual(api.target, null);
      assert.strictEqual(found.find((entry) => entry.name === 'web').custom, undefined);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  // ─── the verbs ───────────────────────────────────────────────────────────────
  test('custom-target: a target with no package.json scripts declares no verbs', () => {
    const root = makeBrand({ scripts: {} });
    try {
      const entry = discoverTargets(root).find((item) => item.name === 'api');
      assert.deepStrictEqual(targetScripts(entry.path), {});
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  // ─── service ops: skipped, except workspace ──────────────────────────────────
  test('custom-target: the workspace structure check recognizes the dir, never warns it unmapped', async () => {
    const root = makeBrand();
    const lines = [];
    const original = console.log;
    console.log = (...args) => lines.push(args.join(' '));

    try {
      const targets = discoverTargets(root);
      const result = await ensureStructure({
        brandRoot: root,
        brand: {
          root,
          config: { ...BASE, targets: { web: { type: 'web' }, api: { type: 'custom' } } },
          enabledTargets: ['web', 'api'],
        },
        targets,
        options: {},
      });

      assert.notStrictEqual(result.status, 'error');
      assert.doesNotMatch(lines.join('\n'), /maps to no target/);
      // The declared custom target with no dir IS still a problem, same as a
      // framework target's — proven below
    } finally {
      console.log = original;
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('custom-target: a declared custom target with no dir is reported like any other', async () => {
    const root = makeBrand({ dirs: ['web'] });
    try {
      const result = await ensureStructure({
        brandRoot: root,
        brand: {
          root,
          config: { ...BASE, targets: { web: { type: 'web' }, api: { type: 'custom' } } },
          enabledTargets: ['web', 'api'],
        },
        targets: discoverTargets(root),
        options: {},
      });

      assert.strictEqual(result.status, 'error');
      assert.match(result.error, /targets\/api/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  // ─── the dev fan-out ─────────────────────────────────────────────────────────
  test('custom-target: omega dev boots the custom target beside the framework legs', () => {
    const { selected } = selectDevTargets({ available: [{ name: 'web', target: 'web' }, { name: 'backend', target: 'backend' }, { name: 'api', target: null }], custom: ['api'] });
    assert.deepStrictEqual(selected.sort(), ['api', 'backend', 'web']);
  });

  test('custom-target: --target= still narrows to one custom leg', () => {
    const { selected } = selectDevTargets({ available: [{ name: 'web', target: 'web' }, { name: 'api', target: null }], custom: ['api'], target: 'api' });
    assert.deepStrictEqual(selected, ['api']);
  });

  test('custom-target: a custom target with no start script is not a dev leg — naming it stops the boot', () => {
    assert.throws(() => selectDevTargets({ available: [{ name: 'web', target: 'web' }], custom: [], target: 'api' }), (error) => {
        assert.strictEqual(error.refusal, true);
        assert.match(error.message, /Unknown --target token "api"/);
        return true;
      });
  });

  // ─── the deploy / test fan-outs ──────────────────────────────────────────────
  test('custom-target: the brand deploy fan-out includes custom targets, LAST', () => {
    const { selected } = selectTargets({
      targets: [
        { name: 'api', target: null, custom: true },
        { name: 'web', target: 'web' },
        { name: 'backend', target: 'backend' },
      ],
    });

    // Framework order is unchanged and custom targets deploy after them — the
    // brand's own services depend on the API being live, never the reverse
    assert.deepStrictEqual(selected.map((entry) => entry.name), ['backend', 'web', 'api']);
  });

  test('custom-target: the fan-outs run a custom target\'s own script, bare', () => {
    const root = makeBrand({ scripts: { deploy: 'render deploy', test: 'node --test' } });
    try {
      const entry = discoverTargets(root).find((item) => item.name === 'api');

      const deploy = resolveTargetRun(entry, 'deploy', ['--snapshot=abc']);
      assert.strictEqual(deploy.kind, 'custom');
      assert.strictEqual(deploy.command, 'npm');
      assert.deepStrictEqual(deploy.args, ['run', 'deploy'], 'a package script has no contract for the brand flags');
      assert.strictEqual(deploy.label, 'npm run deploy');

      // An absent verb is the loud skip, never an error
      const clean = resolveTargetRun(entry, 'clean', []);
      assert.strictEqual(clean.kind, 'skip');
      assert.match(clean.detail, /no "clean" script/);

      // A DRY RUN must never execute a custom script: it has no contract for the flag
      const dry = resolveTargetRun(entry, 'deploy', ['--dry-run'], { dryRun: true });
      assert.strictEqual(dry.kind, 'plan');
      assert.match(dry.detail, /npm run deploy/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  // ─── the in-process scaffold the deploy fan-out calls (#901) ─────────────────
  test('resolveTargetScaffold: a framework target resolves its own ensure-target function', () => {
    const root = makeBrand();
    try {
      // The entry every framework exposes at ONE subpath, staged here as the
      // installed package the target's dependency declaration points at.
      jetpack.write(join(root, 'node_modules', '@omega.js', 'web', 'package.json'), { name: '@omega.js/web' });
      jetpack.write(join(root, 'node_modules', '@omega.js', 'web', 'ensure-target.js'), 'exports.ensureTarget = () => ({ written: [], merged: [], changed: [] });\n');

      const entry = discoverTargets(root).find((item) => item.name === 'web');
      const scaffold = resolveTargetScaffold(entry);

      assert.strictEqual(scaffold.kind, 'framework');
      assert.strictEqual(scaffold.framework, '@omega.js/web');
      assert.strictEqual(typeof scaffold.ensureTarget, 'function');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('resolveTargetScaffold: a framework exposing no ensure-target entry is an ERROR naming it', () => {
    const root = makeBrand();
    try {
      jetpack.write(join(root, 'node_modules', '@omega.js', 'web', 'package.json'), { name: '@omega.js/web' });

      const entry = discoverTargets(root).find((item) => item.name === 'web');
      const scaffold = resolveTargetScaffold(entry);

      assert.strictEqual(scaffold.kind, 'error');
      assert.match(scaffold.detail, /@omega\.js\/web exposes no ensure-target entry/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('resolveTargetScaffold: an ensure-target that THROWS at load is an ERROR naming the package', () => {
    const root = makeBrand();
    try {
      jetpack.write(join(root, 'node_modules', '@omega.js', 'web', 'package.json'), { name: '@omega.js/web' });
      jetpack.write(join(root, 'node_modules', '@omega.js', 'web', 'ensure-target.js'), 'throw new Error("boom at load");\n');

      const entry = discoverTargets(root).find((item) => item.name === 'web');
      const scaffold = resolveTargetScaffold(entry);

      assert.strictEqual(scaffold.kind, 'error');
      assert.match(scaffold.detail, /@omega\.js\/web\/ensure-target failed to load: boom at load/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('resolveTargetScaffold: a custom target has no framework scaffold, and that is a SKIP', () => {
    const root = makeBrand({ scripts: { deploy: 'render deploy' } });
    try {
      const entry = discoverTargets(root).find((item) => item.name === 'api');
      const scaffold = resolveTargetScaffold(entry);

      assert.strictEqual(scaffold.kind, 'skip');
      assert.match(scaffold.detail, /no framework scaffold/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('custom-target: --target= addresses a custom target by name', () => {
    const { selected } = selectTargets({
      targets: [{ name: 'api', target: null, custom: true }, { name: 'web', target: 'web' }],
      target: 'api',
    });

    assert.deepStrictEqual(selected.map((entry) => entry.name), ['api']);
  });
});
