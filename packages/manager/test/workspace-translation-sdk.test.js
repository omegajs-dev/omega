// Tests for the workspace `translation-sdk` ensure op
// ([#168](https://github.com/Omega-JS-Stack/omega/issues/168)): a web target whose
// resolved config translates with the `claude` provider declares
// @anthropic-ai/claude-agent-sdk and gets it installed, the same converge-to-
// config way the other workspace ops reconcile brand files. Converged = zero
// mutation, dry run plans without writing, translation off / provider chatgpt
// is untouched, and the install runs through a recording fake (never npm).

const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');

// The machine registry is per-machine state: this file's fixtures record into a temp home.
require('@omega.js/devkit/test/temp-home');

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const translationSdkOp = require('../src/services/workspace/ensure/translation-sdk.js');

const SDK = '@anthropic-ai/claude-agent-sdk';
const { FALLBACK_RANGE } = translationSdkOp;

/**
 * Stage a brand monorepo with one website target. `translation` is the raw
 * section for the BRAND config (the shared layer every target inherits); `pkg`
 * overrides the target's package.json. The brand is removed when the case `t` ends.
 */
function stageBrand(t, { translation, pkg, target = 'web' } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'omega-translation-sdk-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  fs.writeFileSync(path.join(root, 'package.json'), `${JSON.stringify({
    name: 'fixture-brand',
    private: true,
    workspaces: ['targets/*'],
  }, null, 2)}\n`);

  fs.mkdirSync(path.join(root, 'config'));
  fs.writeFileSync(path.join(root, 'config', 'omega.json5'), `${JSON.stringify({
    brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://fixture-brand.test' },
    targets: { [target]: {} },
    ...(translation ? { translation } : {}),
  }, null, 2)}\n`);

  const targetName = target === 'web' ? 'website' : target;
  const targetPath = path.join(root, 'targets', targetName);
  fs.mkdirSync(targetPath, { recursive: true });
  fs.writeFileSync(path.join(targetPath, 'package.json'), `${JSON.stringify(pkg || {
    name: `fixture-${targetName}`,
    private: true,
    dependencies: { '@omega.js/web': '^0.1.0' },
  }, null, 2)}\n`);

  return { root, targetPath, targets: [{ name: targetName, dir: `targets/${targetName}`, path: targetPath, target }] };
}

/** Recording install fake: the op never shells out to npm in tests. */
function fakeRun(result = { success: true }) {
  const calls = [];
  const run = async (command, args, cwd) => {
    calls.push([command, args.join(' '), cwd]);
    return result;
  };
  run.calls = calls;
  return run;
}

const readPkg = (targetPath) => JSON.parse(fs.readFileSync(path.join(targetPath, 'package.json'), 'utf8'));

const CLAUDE = { languages: ['es'] }; // enabled + provider default to on/claude

describe('workspace-translation-sdk', () => {
  // ─── Drift ───────────────────────────────────────────────────────────────────
  test('translation-sdk: claude translation + no dep → package.json gains it and npm install runs', async (t) => {
    const { root, targetPath, targets } = stageBrand(t, { translation: CLAUDE });
    const run = fakeRun();

    const result = await translationSdkOp({ brandRoot: root, targets, runCommand: run });

    assert.deepStrictEqual(result.output.translationSdk, { added: ['website'], installed: true });

    const pkg = readPkg(targetPath);
    assert.strictEqual(pkg.dependencies[SDK], FALLBACK_RANGE, 'the fallback range (no web installed in this fixture)');
    assert.strictEqual(pkg.dependencies['@omega.js/web'], '^0.1.0', 'existing deps survive');

    assert.deepStrictEqual(run.calls, [['npm', 'install --no-audit --no-fund', root]]);
  });

  test('translation-sdk: the range comes from the INSTALLED web package\'s optional peer', async (t) => {
    const { root, targetPath, targets } = stageBrand(t, { translation: CLAUDE });
    const webRoot = path.join(root, 'node_modules', '@omega.js', 'web');
    fs.mkdirSync(webRoot, { recursive: true });
    fs.writeFileSync(path.join(webRoot, 'package.json'), JSON.stringify({
      name: '@omega.js/web',
      peerDependencies: { [SDK]: '>=9.9' },
    }));

    await translationSdkOp({ brandRoot: root, targets, runCommand: fakeRun() });

    assert.strictEqual(readPkg(targetPath).dependencies[SDK], '>=9.9');
  });

  test('translation-sdk: the fallback range still matches web\'s declared optional peer', () => {
    const webPkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'web', 'package.json'), 'utf8'));

    assert.strictEqual(webPkg.peerDependencies[SDK], FALLBACK_RANGE, 'packages/web bumped its optional peer: update FALLBACK_RANGE in ensure/translation-sdk.js');
  });

  test('translation-sdk: explicit enabled + provider claude drifts the same way', async (t) => {
    const { root, targetPath, targets } = stageBrand(t, {
      translation: { enabled: true, provider: 'claude', languages: ['fr'] },
    });

    const result = await translationSdkOp({ brandRoot: root, targets, runCommand: fakeRun() });

    assert.deepStrictEqual(result.output.translationSdk.added, ['website']);
    assert.ok(readPkg(targetPath).dependencies[SDK]);
  });

  test('translation-sdk: a failed install warns and the dep stays declared', async (t) => {
    const { root, targetPath, targets } = stageBrand(t, { translation: CLAUDE });

    const result = await translationSdkOp({
      brandRoot: root,
      targets,
      runCommand: fakeRun({ success: false, error: 'exit code 1' }),
    });

    assert.strictEqual(result.status, 'warned');
    assert.deepStrictEqual(result.output.translationSdk, { added: ['website'], installed: false, error: 'exit code 1' });
    assert.ok(readPkg(targetPath).dependencies[SDK]);
  });

  // ─── Converged ───────────────────────────────────────────────────────────────
  test('translation-sdk: dep already declared → null return, byte-identical package.json, no install', async (t) => {
    const { root, targetPath, targets } = stageBrand(t, {
      translation: CLAUDE,
      pkg: { name: 'fixture-website', dependencies: { '@omega.js/web': '^0.1.0', [SDK]: '^0.2.138' } },
    });
    const before = fs.readFileSync(path.join(targetPath, 'package.json'), 'utf8');
    const run = fakeRun();

    assert.strictEqual(await translationSdkOp({ brandRoot: root, targets, runCommand: run }), null);
    assert.strictEqual(fs.readFileSync(path.join(targetPath, 'package.json'), 'utf8'), before);
    assert.deepStrictEqual(run.calls, []);
  });

  test('translation-sdk: a devDependency declaration counts as converged', async (t) => {
    const { root, targets } = stageBrand(t, {
      translation: CLAUDE,
      pkg: { name: 'fixture-website', devDependencies: { [SDK]: '>=0.2' } },
    });
    const run = fakeRun();

    assert.strictEqual(await translationSdkOp({ brandRoot: root, targets, runCommand: run }), null);
    assert.deepStrictEqual(run.calls, []);
  });

  test('translation-sdk: a second pass over a healed target changes nothing', async (t) => {
    const { root, targetPath, targets } = stageBrand(t, { translation: CLAUDE });

    await translationSdkOp({ brandRoot: root, targets, runCommand: fakeRun() });
    const healed = fs.readFileSync(path.join(targetPath, 'package.json'), 'utf8');

    const run = fakeRun();
    assert.strictEqual(await translationSdkOp({ brandRoot: root, targets, runCommand: run }), null);
    assert.strictEqual(fs.readFileSync(path.join(targetPath, 'package.json'), 'utf8'), healed);
    assert.deepStrictEqual(run.calls, []);
  });

  // ─── Dry run ─────────────────────────────────────────────────────────────────
  test('translation-sdk: dry run plans the add + install and writes nothing', async (t) => {
    const { root, targetPath, targets } = stageBrand(t, { translation: CLAUDE });
    const before = fs.readFileSync(path.join(targetPath, 'package.json'), 'utf8');
    const run = fakeRun();

    const result = await translationSdkOp({ brandRoot: root, targets, options: { dryRun: true }, runCommand: run });

    assert.deepStrictEqual(result.output, { translationSdk: 'planned' });
    assert.strictEqual(fs.readFileSync(path.join(targetPath, 'package.json'), 'utf8'), before);
    assert.deepStrictEqual(run.calls, []);
  });

  // ─── Gates ───────────────────────────────────────────────────────────────────
  test('translation-sdk: translation off (no languages, or enabled false) is untouched', async (t) => {
    for (const translation of [undefined, { languages: [] }, { enabled: false, languages: ['es'] }]) {
      const { root, targetPath, targets } = stageBrand(t, { translation });
      const before = fs.readFileSync(path.join(targetPath, 'package.json'), 'utf8');
      const run = fakeRun();

      assert.strictEqual(await translationSdkOp({ brandRoot: root, targets, runCommand: run }), null);
      assert.strictEqual(fs.readFileSync(path.join(targetPath, 'package.json'), 'utf8'), before);
      assert.deepStrictEqual(run.calls, []);
    }
  });

  test('translation-sdk: the chatgpt provider needs no SDK, so the target is untouched', async (t) => {
    const { root, targetPath, targets } = stageBrand(t, {
      translation: { languages: ['es'], providers: { chatgpt: {} } },
    });
    const before = fs.readFileSync(path.join(targetPath, 'package.json'), 'utf8');
    const run = fakeRun();

    assert.strictEqual(await translationSdkOp({ brandRoot: root, targets, runCommand: run }), null);
    assert.strictEqual(fs.readFileSync(path.join(targetPath, 'package.json'), 'utf8'), before);
    assert.deepStrictEqual(run.calls, []);
  });

  test('translation-sdk: an unreadable translation section warns instead of halting the walk', async (t) => {
    const { root, targetPath, targets } = stageBrand(t, { translation: { languages: ['zz'] } });
    const before = fs.readFileSync(path.join(targetPath, 'package.json'), 'utf8');
    const run = fakeRun();

    const result = await translationSdkOp({ brandRoot: root, targets, runCommand: run });

    assert.strictEqual(result.status, 'warned', 'the workspace runner is stopOnError, so this must not throw');
    assert.strictEqual(result.output.findings.length, 1);
    assert.match(result.output.findings[0], /^website: Unknown translation language\(s\): zz/);
    assert.strictEqual(fs.readFileSync(path.join(targetPath, 'package.json'), 'utf8'), before, 'the target is left alone');
    assert.deepStrictEqual(run.calls, []);
  });

  test('translation-sdk: non-web targets are untouched (their framework ships the SDK)', async (t) => {
    const { root, targetPath, targets } = stageBrand(t, { translation: CLAUDE, target: 'extension' });
    const before = fs.readFileSync(path.join(targetPath, 'package.json'), 'utf8');
    const run = fakeRun();

    assert.strictEqual(await translationSdkOp({ brandRoot: root, targets, runCommand: run }), null);
    assert.strictEqual(fs.readFileSync(path.join(targetPath, 'package.json'), 'utf8'), before);
    assert.deepStrictEqual(run.calls, []);
  });
});
