/**
 * The pre-commit hook omega keeps in every brand with a repo of its own: it hands a commit
 * with a file over 200 kB to `omega shrink`. First which brands get it and whose hook stays;
 * then the hook at work, started by git itself on a real commit, with an omega that only notes
 * how it was called. What the verb does is commands/shrink/shrink.test.js's.
 */
require('../../lib/machine-floor.js');

const assert = require('node:assert/strict');
const { describe, test, captureConsole, run, writeTree } = require('@omega.js/devkit/test');
const { recordTools, NO_RECORDED_TOOLS } = require('@omega.js/devkit/test/recorded-tools');
const { typedFromEnv } = require('@omega.js/devkit/typed-path');
const fs = require('node:fs');
const path = require('node:path');
const { stripVTControlCharacters } = require('node:util');
const jetpack = require('fs-jetpack');

const { runService } = require('../../../src/manage.js');
const { loadBrand } = require('../../../src/lib/brand.js');
const { installedMachine } = require('../../lib/fake-claude.js');
const { gitBrand } = require('../../lib/git-brand.js');
const { snapshot } = require('../../lib/tree-snapshot.js');

const HOOK = '.git/hooks/pre-commit';

// A file over this many bytes is what starts omega
const LIGHT_BYTES = 200_000;

const UNCHECKED = 'omega: the commit goes on, its photos and large files unchecked.\n';

// A pre-commit hook the brand wrote, and one that calls the verb: that one is no less the brand's
const OWN_HOOK = '#!/bin/sh\nnpm run lint\n';
const CALLING_HOOK = '#!/bin/sh\nnpx omega shrink\n[ $? -eq 2 ] && exit 1\nnpm run lint\n';

// Loaded in the case that asks: the cases of the walk ask the walk alone
const ensureCommitHook = (...args) => require('../../../src/lib/commit-hook.js').ensureCommitHook(...args);

/** A brand's repo on a machine that has the omega plugin already, as gitBrand() shapes it. */
const brandWorld = (shape) => ({ ...gitBrand(shape), env: installedMachine().claudeOnPath() });

/** Run the workspace service on the brand, as `omega manage` and `npm start` do. */
async function walk({ root, env }, options = {}) {
  const result = await runService('workspace', loadBrand(root, { env }), { env, ...options });
  assert.notStrictEqual(result.status, 'error', `the service reached every operation: ${result.error}`);
}

const textOf = (root, file = HOOK) => jetpack.read(path.join(root, file));

/** Put a file of this many bytes in the brand, no text, and stage it. */
function stage({ root, git }, file, bytes) {
  jetpack.write(path.join(root, file), Buffer.alloc(bytes));
  git('add', file);
}

/** Commit what is staged, git starting the hook as it does for a person. */
const commit = ({ root }) => run('git', ['commit', '-qm', 'a commit'], { cwd: root });

/** The message of the last commit. */
const lastCommit = ({ git }) => git('log', '-1', '--format=%s');

describe('workspace-commit-hook', () => {
  for (const [label, shape] of [
    ['on linked omega, with workkit\'s settings', { linked: true, settings: { enabled: true } }],
    ['on published omega, with no workkit', {}],
  ]) {
    test(`a brand ${label} gets the hook, git starts it, and a second walk writes nothing`, async () => {
      const world = brandWorld(shape);

      await walk(world);

      const written = snapshot(world.root)[path.normalize(HOOK)];
      assert.notStrictEqual(written, undefined, 'no hook was written');
      await walk(world);
      assert.deepStrictEqual(snapshot(world.root)[path.normalize(HOOK)], written);
      assert.strictEqual(ensureCommitHook(world.root, { env: world.env }), 'present');

      // No omega is installed here, which the hook says on a commit it has to look at
      stage(world, 'sound.bin', LIGHT_BYTES + 1);
      assert.strictEqual(commit(world).output, UNCHECKED);
    });
  }

  test('with core.hooksPath on workkit\'s folder, the hook lands in the repo\'s own hooks folder', async () => {
    const world = brandWorld({ settings: { enabled: true } });
    const kit = writeTree({ 'workkit/githooks/pre-commit': '#!/bin/sh\n' }, 'omega-commit-hook-kit-');
    world.git('config', 'core.hooksPath', path.join(kit, 'workkit', 'githooks'));

    await walk(world);

    assert.strictEqual(ensureCommitHook(world.root, { env: world.env }), 'present');
    assert.match(textOf(world.root), /omega/);
    assert.strictEqual(textOf(kit, 'workkit/githooks/pre-commit'), '#!/bin/sh\n');
  });

  test('an older text of omega\'s hook is healed', () => {
    const { root, env } = brandWorld();
    assert.strictEqual(ensureCommitHook(root, { env }), 'created');
    const right = textOf(root);
    jetpack.write(path.join(root, HOOK), `${right.split('\n').slice(0, 2).join('\n')}\nexit 0\n`);

    assert.strictEqual(ensureCommitHook(root, { env }), 'healed');

    assert.strictEqual(textOf(root), right);
  });

  const CALL_IT = 'Call npx omega shrink in it and stop the commit on exit code 2, or photos go into git at their full size.';
  for (const [label, file, text, hooksPath, says] of [
    ['a pre-commit hook of its own keeps it byte for byte and gets no hook: one line says what to call', HOOK, OWN_HOOK, null,
      [`This brand has a pre-commit hook of its own (.git/hooks/pre-commit), so omega adds none. ${CALL_IT}`]],
    ['its hooks in a folder of its own, with no pre-commit in it, gets no hook: one line says what to call', '.husky/pre-push', OWN_HOOK, '.husky',
      [`This brand keeps its git hooks in .husky, so omega adds none. ${CALL_IT}`]],
    ['a pre-commit hook of its own that calls omega shrink keeps it byte for byte, and no line asks for more', HOOK, CALLING_HOOK, null, []],
  ]) {
    test(`a brand with ${label}`, async (t) => {
      const world = brandWorld();
      const { root, git } = world;
      jetpack.write(path.join(root, file), text);
      fs.chmodSync(path.join(root, file), 0o755);
      if (hooksPath) git('config', 'core.hooksPath', hooksPath);
      const lines = captureConsole(t, ['log', 'warn', 'error']);

      // Typed in the brand's folder, so the line names its files from there
      await walk({ root, env: { ...world.env, ...typedFromEnv(root, process.cwd()) } });

      assert.strictEqual(textOf(root, file), text);
      assert.deepStrictEqual([HOOK, '.husky/pre-commit'].filter((each) => each !== file && textOf(root, each) !== undefined), []);
      // Each behind the mark of its kind
      const told = lines.map(stripVTControlCharacters).filter((line) => line.includes('npx omega shrink')).map((line) => line.trim().replace(/^\S+ /, ''));
      assert.deepStrictEqual(told, says, lines.join('\n'));
    });
  }

  test('a brand inside another repo gets no hook', async () => {
    const world = brandWorld({ nested: true });

    await walk(world);

    assert.strictEqual(ensureCommitHook(world.root, { env: world.env }), 'absent');
    assert.strictEqual(textOf(world.repo), undefined);
  });

  test('a dry run says in one line what it would write, and writes no file', async (t) => {
    const world = brandWorld();
    const before = snapshot(world.root);
    const lines = captureConsole(t, ['log', 'warn', 'error']);

    await walk(world, { dryRun: true });

    assert.strictEqual(lines.filter((line) => line.includes('pre-commit hook')).length, 1, lines.join('\n'));
    assert.deepStrictEqual(snapshot(world.root), before);
  });
});

/**
 * A brand that has the hook, and a stand-in for the omega it starts.
 * @param {{ status?: number, committed?: boolean }} [shape] - How the stand-in ends, and whether the repo has a commit yet
 * @returns {{ root: string, git: function(...string): string, bin: string, calls: function(): object[] }} The brand and git run
 *   in it, the stand-in's place, and each start of omega
 */
function hookWorld({ status = 0, committed = true } = {}) {
  const { root, git, env } = brandWorld({ committed });
  ensureCommitHook(root, { env });
  const { env: { PATH }, calls } = recordTools({ omega: { shrink: { status } } }, { keeps: git('rev-parse', '--local-env-vars').split('\n') });
  const bin = path.join(root, 'node_modules', '.bin', 'omega');
  jetpack.dir(path.dirname(bin));
  fs.symlinkSync(path.join(PATH.split(path.delimiter)[0], 'omega'), bin);
  return { root, git, bin, calls };
}

describe('the pre-commit hook of a brand', { skip: NO_RECORDED_TOOLS }, () => {
  test('a commit of texts alone starts no omega, however large one is', () => {
    const world = hookWorld();
    jetpack.write(path.join(world.root, 'package-lock.json'), '{ "a": "line of a lock file" }\n'.repeat(13_000));
    world.git('add', 'package-lock.json');

    const { status, output } = commit(world);

    assert.strictEqual(status, 0, output);
    assert.ok(Number(world.git('cat-file', '-s', 'HEAD:package-lock.json')) > LIGHT_BYTES);
    assert.deepStrictEqual(world.calls(), []);
  });

  test('a commit of texts and of files up to 200 kB starts no omega', () => {
    const world = hookWorld();
    jetpack.write(path.join(world.root, 'targets', 'web', 'page.md'), 'A page.\n');
    world.git('add', '-A');
    stage(world, 'sound.bin', LIGHT_BYTES);

    const { status, output } = commit(world);

    assert.strictEqual(status, 0, output);
    assert.deepStrictEqual(world.calls(), []);
  });

  for (const [label, committed] of [['a commit', true], ['the first commit of a repo', false]]) {
    test(`${label} with a file over 200 kB starts omega once, on the commit's index and with none of git's own variables`, () => {
      const world = hookWorld({ committed });
      stage(world, 'sound.bin', LIGHT_BYTES + 1);

      const { status, output } = commit(world);

      assert.strictEqual(status, 0, output);
      const started = world.calls().map(({ args: [verb, index, ...more], env }) => ({
        verb,
        // git names it from the repo's root, where a hook starts
        index: path.resolve(world.root, index.replace(/^--index=/, '')),
        more,
        inherited: Object.keys(env).filter((name) => env[name] !== ''),
      }));
      assert.deepStrictEqual(started, [{ verb: 'shrink', index: path.join(world.root, '.git', 'index'), more: [], inherited: [] }]);
    });
  }

  test('a merge that brings a file over 200 kB starts no omega', () => {
    const world = hookWorld();
    const { root, git, calls } = world;
    git('switch', '-qc', 'side');
    stage(world, 'sound.bin', LIGHT_BYTES + 1);
    commit(world);
    git('switch', '-q', 'main');
    jetpack.write(path.join(root, 'page.md'), 'A page.\n');
    git('add', 'page.md');
    commit(world);
    // git starts the hook for the commit that ends a merge by hand
    git('merge', '-q', '--no-commit', 'side');
    const earlier = calls().length;

    const { status, output } = commit(world);

    assert.strictEqual(status, 0, output);
    assert.strictEqual(git('cat-file', '-s', 'HEAD:sound.bin'), String(LIGHT_BYTES + 1));
    assert.strictEqual(calls().length, earlier);
  });

  test('a file over 200 kB that only moved starts no omega', () => {
    const world = hookWorld();
    stage(world, 'sound.bin', LIGHT_BYTES + 1);
    commit(world);
    world.git('mv', 'sound.bin', 'theme.bin');
    const earlier = world.calls().length;

    const { status, output } = commit(world);

    assert.strictEqual(status, 0, output);
    assert.strictEqual(world.calls().length, earlier);
  });

  for (const [label, world] of [
    ['is not installed', () => {
      const brand = hookWorld();
      fs.rmSync(path.join(brand.root, 'node_modules'), { recursive: true });
      return brand;
    }],
    ['ends with 1', () => hookWorld({ status: 1 })],
  ]) {
    test(`a commit goes on where omega ${label}, and one line says that nothing was checked`, () => {
      const brand = world();
      stage(brand, 'sound.bin', LIGHT_BYTES + 1);

      const { status, output } = commit(brand);

      assert.strictEqual(status, 0, output);
      assert.strictEqual(output, UNCHECKED);
      assert.strictEqual(lastCommit(brand), 'a commit');
    });
  }

  test('an omega that ends with 2 stops the commit, and the file stays staged', () => {
    const world = hookWorld({ status: 2 });
    stage(world, 'sound.bin', LIGHT_BYTES + 1);

    const { status, output } = commit(world);

    assert.notStrictEqual(status, 0, output);
    assert.strictEqual(lastCommit(world), 'the brand');
    assert.strictEqual(world.git('diff', '--cached', '--name-only'), 'sound.bin');
  });
});
