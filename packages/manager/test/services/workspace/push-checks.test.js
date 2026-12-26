/**
 * What omega keeps in a linked brand so that a check of its pushes on GitHub can install
 * omega: the pre-push hook that starts `omega snapshot`, and the `hooks.beforeInstall` line
 * a check runs ahead of its install. First which brands have them; then the hook, started as
 * a program with the lines git hands one; then the line, on a checkout as GitHub's runner
 * makes one. No case pushes. git is real, and each repo it reads is a folder of the case's own.
 */
require('../../lib/machine-floor.js');

const assert = require('node:assert/strict');
const { describe, test, mkTmp, applyEnv, ownEnv, captureConsole, run, runOk, writeTree } = require('@omega.js/devkit/test');
const { recordTools, NO_RECORDED_TOOLS } = require('@omega.js/devkit/test/recorded-tools');
const { typedFromEnv } = require('@omega.js/devkit/typed-path');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { stripVTControlCharacters } = require('node:util');
const jetpack = require('fs-jetpack');

const { runService } = require('../../../src/manage.js');
const { loadBrand } = require('../../../src/lib/brand.js');
const { installedMachine } = require('../../lib/fake-claude.js');
const { snapshot } = require('../../lib/tree-snapshot.js');

// git has a home and a config of this file's own, so it reads nobody's name, signing key, hooks folder or credentials.
// The upkeep it starts on its own after a commit would change the files of a repo while a case compares them
const HOME = writeTree({ gitconfig: '[user]\n\tname = Fixture\n\temail = fixture@example.com\n[maintenance]\n\tauto = false\n' }, 'omega-push-checks-home-');
applyEnv({ HOME, XDG_CONFIG_HOME: undefined, GIT_CONFIG_GLOBAL: path.join(HOME, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: 'file' });

const DEPLOYS_GUIDE = path.join(__dirname, '..', '..', '..', '..', '..', 'docs', 'shared', 'deploys.md');

const SETTINGS = '.workkit/settings.json';
const HOOK = '.git/hooks/pre-push';

// A line of the brand's own, which its checks run too
const OWN_LINE = { command: 'npm install -g firebase-tools' };

// Another text of omega's own line: it finds the commit's snapshot on the branch and unpacks it, in fewer words
const OLDER_LINE = { command: 'git fetch origin omega-checks && git archive "$(git log -1 --format=%H --grep="chore(checks): snapshot $(git rev-parse HEAD)" FETCH_HEAD)" | tar -xf -' };

// A pre-push hook the brand wrote: it starts the same verb, and is no less the brand's
const OWN_HOOK = '#!/bin/sh\nnpx omega snapshot\nnpm run lint\n';

// Loaded in the case that asks: the cases of a brand that gets nothing ask the walk alone
const ensurePushChecks = async (...args) => require('../../../src/lib/push-checks.js').ensurePushChecks(...args);

// ─── A brand and its repo ───

/** Write the brand's two manifests: omega linked to the checkout beside it, or at a registry version. */
function writeManifests(root, { linked }) {
  jetpack.write(path.join(root, 'package.json'), {
    name: 'fixture-brand', version: '0.0.1', private: true, workspaces: ['targets/*'], devDependencies: { '@omega.js/web': linked ? 'file:../packages/web' : '1.0.0' },
  });
  jetpack.write(path.join(root, 'targets', 'web', 'package.json'), {
    name: 'fixture-web', version: '0.0.1', private: true, dependencies: { '@omega.js/web': linked ? 'file:../../../packages/web' : '1.0.0' },
  });
}

/**
 * A brand of one website, committed whole, on a machine that has the omega plugin already.
 * @param {{ linked?: boolean, nested?: boolean, settings?: object|string|null }} [shape] - Whether omega is linked or a registry
 *   version, whether the brand sits in a repo around it, and what its workkit settings file holds, null for none
 * @returns {{ root: string, repo: string, env: object, git: function(...string): string }} The brand, the repo it is in, the
 *   env of its machine, and git run in that repo
 */
function brandWorld({ linked = true, nested = false, settings = { enabled: true, hooks: { beforeInstall: [OWN_LINE] } } } = {}) {
  const base = mkTmp('omega-push-checks-');
  const root = path.join(base, 'brand');
  jetpack.write(path.join(base, 'packages', 'web', 'package.json'), { name: '@omega.js/web', version: '1.0.0' });
  jetpack.write(path.join(root, 'config', 'omega.json5'), '{ brand: { id: \'fixture-brand\', name: \'Fixture Brand\', url: \'https://fixture-brand.test\' }, targets: { web: { type: \'web\' } } }\n');
  writeManifests(root, { linked });
  if (settings !== null) jetpack.write(path.join(root, SETTINGS), settings);

  const repo = nested ? base : root;
  const git = (...args) => runOk('git', args, { cwd: repo }).trim();
  git('init', '-q', '-b', 'main', '--template=');
  git('add', '-A');
  git('commit', '-qm', 'the brand');
  return { root, repo, env: installedMachine().claudeOnPath(), git };
}

/** Run the workspace service on the brand, as `omega manage`, `npm start` and a root `omega deploy` do. */
async function runWorkspace({ root, env }, options = {}) {
  const result = await runService('workspace', loadBrand(root, { env }), { env, ...options });
  assert.notStrictEqual(result.status, 'error', `the service reached every operation: ${result.error}`);
}

const textOf = (root, file) => jetpack.read(path.join(root, file));
const linesOf = (root) => jetpack.read(path.join(root, SETTINGS), 'json').hooks?.beforeInstall ?? [];
const isOmegas = ({ command }) => command.includes('omega-checks');

/** The size and time of the hook and of the settings file, so a write of the same text shows. */
function stampsOf(root) {
  const entries = snapshot(root);
  return [HOOK, SETTINGS].map((file) => entries[path.normalize(file)]);
}

/** workkit's hooks folder as a machine has it, reached through its link in the home folder; a repo's `core.hooksPath` names it. */
function workkitFolder() {
  const home = writeTree({
    'kit/workflow/githooks/judge.js': '',
    ...Object.fromEntries(['pre-commit', 'commit-msg', 'pre-push'].map((hook) => [`kit/workflow/githooks/${hook}`, '#!/bin/sh\n'])),
  }, 'omega-workkit-home-');
  for (const hook of ['pre-commit', 'commit-msg', 'pre-push']) fs.chmodSync(path.join(home, 'kit', 'workflow', 'githooks', hook), 0o755);
  jetpack.dir(path.join(home, '.claude'));
  fs.symlinkSync(path.join(home, 'kit', 'workflow'), path.join(home, '.claude', 'workkit'), 'dir');
  return path.join(home, '.claude', 'workkit', 'githooks');
}

// ─── The hook, started as git starts one ───

const NO_COMMIT = '0'.repeat(40);

// The brand's own repo, as git hands its address to a hook
const ORIGIN = 'https://github.com/acme/fixture-brand-omega.git';

/**
 * A brand that has the hook, and a stand-in for the omega it starts.
 * @param {{ status?: number }} [omega] - How the stand-in ends
 * @returns {Promise<{ root: string, git: function(...string): string, head: string, other: string, bin: string, push: function(string[], string=): object, calls: function(): object[] }>}
 *   The brand and git run in it, the commit checked out and another one, the stand-in's place, the hook run with the lines of one
 *   push and the address it goes to, ORIGIN unless the case names one, and each start of omega
 */
async function hookWorld({ status = 0 } = {}) {
  const { root, env, git } = brandWorld();
  git('remote', 'add', 'origin', ORIGIN);
  await ensurePushChecks(root, { env });
  const names = git('rev-parse', '--local-env-vars').split('\n');
  const { env: { PATH }, calls } = recordTools({ omega: { snapshot: { status, stdin: true } } }, { keeps: names });
  const bin = path.join(root, 'node_modules', '.bin', 'omega');
  jetpack.dir(path.dirname(bin));
  fs.symlinkSync(path.join(PATH.split(path.delimiter)[0], 'omega'), bin);

  // What git sets for a hook, all of it naming the brand's repo
  const fromGit = {
    GIT_DIR: path.join(root, '.git'),
    GIT_WORK_TREE: root,
    GIT_INDEX_FILE: path.join(root, '.git', 'index'),
    GIT_PREFIX: 'targets/',
    GIT_CONFIG_PARAMETERS: '\'core.quotePath\'=\'false\'',
  };
  return {
    root,
    git,
    head: git('rev-parse', 'HEAD'),
    other: git('commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'another commit'),
    bin,
    push: (lines, to = ORIGIN) => run(path.join(root, HOOK), ['origin', to], {
      cwd: root, env: { ...env, ...fromGit }, input: lines.map((line) => `${line}\n`).join(''),
    }),
    calls,
  };
}

// ─── The line, run where GitHub's runner runs it ───

// The files of a brand's commit that a snapshot carries too
const MANIFESTS = ['package-lock.json', 'package.json', 'targets/web/package.json'];

/** What the branch holds for one commit: the files a snapshot carries, each naming that commit here. */
const packedFor = (sha) => Object.fromEntries(['omega_modules/omega.js-web-1.0.0.tgz', ...MANIFESTS].map((file) => [file, `${file}, packed for ${sha}\n`]));

/** The command of the line omega writes for a brand's checks. */
async function checksCommand() {
  const { root, env } = brandWorld();
  await ensurePushChecks(root, { env });
  return linesOf(root).find(isOmegas).command;
}

/**
 * A brand's repo on GitHub, with a commit on main for each of <texts>.
 * @param {string[]} texts - What each commit makes of a file that no snapshot carries
 * @returns {{ bare: string, commits: string[] }}
 */
function gitHubRepo(texts) {
  const root = writeTree(Object.fromEntries(MANIFESTS.map((file) => [file, `${file}, as committed\n`])), 'omega-push-checks-pushed-');
  const git = (...args) => runOk('git', args, { cwd: root }).trim();
  git('init', '-q', '-b', 'main', '--template=');
  const commits = texts.map((text) => {
    jetpack.write(path.join(root, 'targets', 'web', 'page.md'), text);
    git('add', '-A');
    git('commit', '-qm', text);
    return git('rev-parse', 'HEAD');
  });
  const bare = path.join(mkTmp('omega-push-checks-github-'), 'brand.git');
  git('clone', '-q', '--bare', root, bare);
  runOk('git', ['config', 'uploadpack.allowAnySHA1InWant', 'true'], { cwd: bare });
  return { bare, commits };
}

/** Put `omega-checks` on GitHub as the verb leaves it: a snapshot of each of <shas>, the last one its tip. */
function landSnapshots(bare, shas) {
  let tip = null;
  for (const sha of shas) {
    const files = writeTree(packedFor(sha), 'omega-packed-');
    const env = ownEnv({ GIT_INDEX_FILE: path.join(mkTmp('omega-packed-index-'), 'index') });
    const git = (...args) => runOk('git', ['--git-dir', bare, '--work-tree', files, ...args], { cwd: files, env }).trim();
    git('add', '-A');
    tip = git('commit-tree', git('write-tree'), ...(tip ? ['-p', tip] : []), '-m', `chore(checks): snapshot ${sha}`);
  }
  runOk('git', ['update-ref', 'refs/heads/omega-checks', tip], { cwd: bare });
}

/** A checkout as GitHub's runner makes one: the one commit, detached, with none of its history. */
function checkout(bare, ref) {
  const dir = mkTmp('omega-runner-');
  const git = (...args) => runOk('git', args, { cwd: dir });
  git('init', '-q', '--template=');
  git('remote', 'add', 'origin', pathToFileURL(bare).href);
  git('fetch', '-q', '--depth=1', 'origin', ref);
  git('checkout', '-q', '--detach', 'FETCH_HEAD');
  return dir;
}

/** Run the line's command as workkit runs one, on a machine whose git has no name to commit under. */
const runLine = (dir, command) => run('bash', ['-c', command], { cwd: dir, env: ownEnv({ GIT_CONFIG_GLOBAL: os.devNull }) });

/** Every file of a checkout with its text, git's own folder left out. */
function filesOf(dir) {
  const files = fs.readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
    .filter((file) => !file.startsWith('.git/'));
  return Object.fromEntries(files.map((file) => [file, fs.readFileSync(path.join(dir, file), 'utf8')]));
}

describe('workspace-push-checks', () => {
  for (const [label, hooksPath] of [['unset', null], ['on workkit\'s folder', workkitFolder]]) {
    test(`a linked brand that uses workkit gets the hook and the line, core.hooksPath ${label}, and a second run writes nothing`, async () => {
      const world = brandWorld();
      const { root, env, git } = world;
      if (hooksPath) git('config', 'core.hooksPath', hooksPath());

      await runWorkspace(world);

      assert.match(textOf(root, HOOK).split('\n')[1], /omega/, 'the second line names the writer');
      assert.strictEqual(linesOf(root).filter(isOmegas).length, 1);
      assert.deepStrictEqual(linesOf(root).filter((line) => !isOmegas(line)), [OWN_LINE]);
      const written = stampsOf(root);
      assert.deepStrictEqual(await ensurePushChecks(root, { env }), { hook: 'present', entry: 'present' });
      assert.deepStrictEqual(stampsOf(root), written);
    });
  }

  test('a dry run answers what it would write, and changes no file', async () => {
    const world = brandWorld();
    const before = snapshot(world.root);

    await runWorkspace(world, { dryRun: true });

    assert.deepStrictEqual(await ensurePushChecks(world.root, { dryRun: true, env: world.env }), { hook: 'created', entry: 'created' });
    assert.deepStrictEqual(snapshot(world.root), before);
  });

  test('an older hook and an older line of omega\'s are healed, each in its place', async () => {
    const { root, env } = brandWorld();
    await ensurePushChecks(root, { env });
    const right = [textOf(root, HOOK), linesOf(root)];
    jetpack.write(path.join(root, HOOK), `${right[0].split('\n').slice(0, 2).join('\n')}\nexit 0\n`);
    jetpack.write(path.join(root, SETTINGS), { enabled: true, hooks: { beforeInstall: right[1].map((line) => (isOmegas(line) ? OLDER_LINE : line)) } });

    assert.deepStrictEqual(await ensurePushChecks(root, { env }), { hook: 'healed', entry: 'healed' });

    assert.deepStrictEqual([textOf(root, HOOK), linesOf(root)], right);
  });

  test('a line of the brand\'s own that names the branch for another end stays, while omega\'s comes and goes', async () => {
    const looks = { command: 'git fetch --quiet origin omega-checks && git log -1 --format=%cr FETCH_HEAD' };
    const { root, env } = brandWorld({ settings: { enabled: true, hooks: { beforeInstall: [looks] } } });

    assert.strictEqual((await ensurePushChecks(root, { env })).entry, 'created');
    assert.strictEqual(linesOf(root).length, 2);
    assert.deepStrictEqual(linesOf(root)[0], looks);

    writeManifests(root, { linked: false });
    assert.strictEqual((await ensurePushChecks(root, { env })).entry, 'removed');
    assert.deepStrictEqual(linesOf(root), [looks]);
  });

  for (const [label, shape] of [
    ['with no workkit settings', { settings: null }],
    ['that says no to workkit', { settings: { enabled: false } }],
    ['inside another repo', { nested: true }],
    ['on registry versions', { linked: false }],
  ]) {
    test(`a brand ${label} gets neither`, async () => {
      const world = brandWorld(shape);
      const settings = textOf(world.root, SETTINGS);

      await runWorkspace(world);

      assert.strictEqual(textOf(world.repo, HOOK), undefined);
      assert.strictEqual(textOf(world.root, SETTINGS), settings);
    });
  }

  const HAS_HOOK = /This brand has a pre-push hook of its own \(.+\), so omega adds none\. Run npx omega snapshot for each push, or its checks are red\./;
  const HAS_FOLDER = /This brand keeps its git hooks in \.husky, so omega adds none\. Run npx omega snapshot for each push, or its checks are red\./;
  for (const [label, file, text, config, says] of [
    ['a pre-push hook of its own', HOOK, OWN_HOOK, () => ({}), HAS_HOOK],
    ['its hooks in a folder of its own, with no pre-push in it', '.husky/pre-commit', '#!/bin/sh\nnpm run lint\n', () => ({ 'core.hooksPath': '.husky' }), HAS_FOLDER],
    // workkit runs the saved folder's pre-push in place of the one in .git/hooks, so omega's would never start there
    ['its own hooks folder saved by workkit', '.husky/pre-push', OWN_HOOK, () => ({ 'core.hooksPath': workkitFolder(), 'workkit.hooksPath': '.husky' }), HAS_HOOK],
  ]) {
    test(`a brand with ${label} keeps it as it is and gets no hook: one line says to send each push by hand`, async (t) => {
      const world = brandWorld();
      const { root, git } = world;
      jetpack.write(path.join(root, file), text);
      fs.chmodSync(path.join(root, file), 0o755);
      for (const [key, value] of Object.entries(config())) git('config', key, value);
      const lines = captureConsole(t, ['log', 'warn', 'error']);

      // Typed in the brand's folder, so the line names its files from there. git answers a folder's real path
      await runWorkspace({ root, env: { ...world.env, ...typedFromEnv(fs.realpathSync(root), process.cwd()) } });

      assert.strictEqual(textOf(root, file), text);
      assert.deepStrictEqual([HOOK, '.husky/pre-push'].filter((each) => each !== file && textOf(root, each) !== undefined), []);
      const told = lines.map(stripVTControlCharacters).filter((line) => line.includes('npx omega snapshot'));
      assert.strictEqual(told.length, 1, lines.join('\n'));
      assert.match(told[0], says);
      assert.strictEqual(linesOf(root).filter(isOmegas).length, 1, 'a snapshot sent by hand is still what its check takes');
    });
  }

  // A write would go through the link, and one into a folder that is gone throws
  test('a pre-push that links to a missing file is a hook of the brand\'s own: the link stays, and nothing is written through it', async () => {
    const { root, env } = brandWorld();
    const missing = path.join(mkTmp('omega-push-checks-gone-'), 'hooks', 'pre-push');
    jetpack.dir(path.dirname(path.join(root, HOOK)));
    fs.symlinkSync(missing, path.join(root, HOOK));

    const { hook } = await ensurePushChecks(root, { env });

    assert.strictEqual(hook, 'foreign');
    assert.strictEqual(fs.readlinkSync(path.join(root, HOOK)), missing);
    assert.strictEqual(fs.existsSync(path.dirname(missing)), false);
  });

  for (const [label, leave] of [
    ['goes back to registry versions', (root) => writeManifests(root, { linked: false })],
    ['turns workkit off', (root) => jetpack.write(path.join(root, SETTINGS), { ...jetpack.read(path.join(root, SETTINGS), 'json'), enabled: false })],
  ]) {
    test(`a brand that ${label} loses the hook and the line, and keeps the lines of its own`, async () => {
      const world = brandWorld();
      const { root, env } = world;
      assert.deepStrictEqual(await ensurePushChecks(root, { env }), { hook: 'created', entry: 'created' });
      leave(root);

      await runWorkspace(world);

      assert.strictEqual(textOf(root, HOOK), undefined);
      assert.deepStrictEqual(linesOf(root), [OWN_LINE]);
      assert.deepStrictEqual(await ensurePushChecks(root, { env }), { hook: 'absent', entry: 'absent' });
    });
  }

  test('a settings file that is not JSON is answered as invalid, and is never written', async () => {
    const settings = '{ "enabled": true,\n';
    const { root, env } = brandWorld({ settings });

    const { entry } = await ensurePushChecks(root, { env });

    assert.strictEqual(entry, 'invalid');
    assert.strictEqual(textOf(root, SETTINGS), settings);
  });
});

describe('the pre-push hook of a linked brand', { skip: NO_RECORDED_TOOLS }, () => {
  test('a push of the commit checked out to a branch starts omega once, with an empty input and none of git\'s own variables', async () => {
    const { head, push, calls } = await hookWorld();

    const { status, output } = push([
      `refs/tags/v1 ${head} refs/tags/v1 ${NO_COMMIT}`,
      `refs/heads/main ${head} refs/heads/main ${NO_COMMIT}`,
      `refs/heads/release ${head} refs/heads/release ${NO_COMMIT}`,
    ]);

    assert.strictEqual(status, 0, output);
    const started = calls().map(({ args, stdin, env }) => ({ args, stdin, inherited: Object.keys(env).filter((name) => env[name] !== '') }));
    assert.deepStrictEqual(started, [{ args: ['snapshot'], stdin: '', inherited: [] }]);
  });

  // The last is what omega's own push hands the hook, for a check and for a deploy alike
  test('a push of a tag, a deleted branch, a branch at another commit or a snapshot starts no omega', async () => {
    const { head, other, push, calls } = await hookWorld();

    const pushes = {
      tag: `refs/tags/v1 ${head} refs/tags/v1 ${NO_COMMIT}`,
      'deleted branch': `(delete) ${NO_COMMIT} refs/heads/old ${head}`,
      'branch at another commit': `refs/heads/side ${other} refs/heads/side ${NO_COMMIT}`,
      snapshot: `${other} ${other} refs/heads/omega-checks ${NO_COMMIT}`,
    };
    for (const [what, line] of Object.entries(pushes)) {
      const { status, output } = push([line]);
      assert.strictEqual(status, 0, `${what}: ${output}`);
      assert.deepStrictEqual(calls(), [], what);
    }
  });

  test('a push to an address that is none of origin\'s starts no omega: a backup, a fork, a folder', async () => {
    const { head, push, calls } = await hookWorld();
    const lines = [`refs/heads/main ${head} refs/heads/main ${NO_COMMIT}`];

    for (const to of ['https://github.com/acme/fixture-brand-omega-backup.git', 'https://github.com/someone/fixture-brand-omega.git', '/backups/fixture-brand-omega.git']) {
      const { status, output } = push(lines, to);
      assert.strictEqual(status, 0, `${to}: ${output}`);
      assert.deepStrictEqual(calls(), [], to);
    }
  });

  // git hands the hook each address as its own rules leave it, so the hook asks git for them the same way
  test('a push to each push address of origin starts omega, one that git rewrites too, and its fetch address then does not', async () => {
    const { head, git, push, calls } = await hookWorld();
    const lines = [`refs/heads/main ${head} refs/heads/main ${NO_COMMIT}`];
    git('config', 'url.https://git.acme.test/.insteadOf', 'acme:');
    for (const url of ['https://git.acme.test/first.git', 'acme:second.git']) git('remote', 'set-url', '--add', '--push', 'origin', url);

    const started = ['https://git.acme.test/first.git', 'https://git.acme.test/second.git', ORIGIN].map((to) => {
      push(lines, to);
      return calls().length;
    });

    assert.deepStrictEqual(started, [1, 2, 2]);
  });

  for (const [label, { status = 0, leave = () => {}, says }] of Object.entries({
    'is not installed': { leave: (bin) => fs.rmSync(bin), says: /^omega: [^\n]+\n$/ },
    'links to a checkout that is gone': {
      leave: (bin) => {
        fs.rmSync(bin);
        fs.symlinkSync(path.join(path.dirname(bin), 'gone'), bin);
      },
      says: /^omega: [^\n]+\n$/,
    },
    fails: { status: 1, says: /^omega: the push goes on without a packed omega\.\n$/ },
  })) {
    test(`a push goes on where omega ${label}: the hook says so in one line and exits 0`, async () => {
      const { head, bin, push } = await hookWorld({ status });
      leave(bin);

      const pushed = push([`refs/heads/main ${head} refs/heads/main ${NO_COMMIT}`]);

      assert.strictEqual(pushed.status, 0, pushed.output);
      assert.match(pushed.output, says);
    });
  }
});

describe('the line a check of a linked brand runs before its install', () => {
  test('a commit whose snapshot is the last, or the one before, gets its own packed files, and every other file stays as it was', async () => {
    const { bare, commits: [work, release] } = gitHubRepo(['the work\n', 'the release\n']);
    landSnapshots(bare, [work, release]);
    const command = await checksCommand();

    for (const sha of [release, work]) {
      const dir = checkout(bare, sha);
      const before = filesOf(dir);

      const { status, output } = runLine(dir, command);

      assert.strictEqual(status, 0, output);
      assert.deepStrictEqual(filesOf(dir), { ...before, ...packedFor(sha) });
    }
  });

  // The runner's checkout has no history, so git shows such a merge as a commit with no parent
  test('the merge GitHub makes of a pull request gets the files of the commit it merges in, never those of the branch it merges to', async () => {
    const { bare, commits: [start, main] } = gitHubRepo(['the start\n', 'the main branch\n']);
    const commit = (...parents) => runOk('git', ['commit-tree', `${main}^{tree}`, ...parents.flatMap((parent) => ['-p', parent]), '-m', 'a pull request'], { cwd: bare }).trim();
    const asked = commit(start);
    runOk('git', ['update-ref', 'refs/pull/1/merge', commit(main, asked)], { cwd: bare });
    landSnapshots(bare, [asked, main]);
    const dir = checkout(bare, 'refs/pull/1/merge');
    const before = filesOf(dir);

    const { status, output } = runLine(dir, await checksCommand());

    assert.strictEqual(status, 0, output);
    assert.deepStrictEqual(filesOf(dir), { ...before, ...packedFor(asked) });
  });

  for (const [label, holds] of [['holds other commits alone', true], ['is not on GitHub', false]]) {
    test(`a commit with no snapshot stops the check with exit 1, naming it, and changes no file, where the branch ${label}`, async () => {
      const { bare, commits: [older, newer] } = gitHubRepo(['the older one\n', 'the newer one\n']);
      if (holds) landSnapshots(bare, [older]);
      const dir = checkout(bare, newer);
      const before = filesOf(dir);

      const { status, output } = runLine(dir, await checksCommand());

      assert.strictEqual(status, 1, output);
      assert.ok(output.includes(`No packed omega for commit ${newer} on the branch omega-checks. In the brand, check that commit out and run: npx omega snapshot. Then run this check again.`), output);
      assert.deepStrictEqual(filesOf(dir), before);
    });
  }

  test('docs/shared/deploys.md holds the command word for word, for a brand whose checks are its own', async () => {
    const command = await checksCommand();

    assert.ok(fs.readFileSync(DEPLOYS_GUIDE, 'utf8').includes(command), `the guide lacks this command:\n${command}`);
  });
});
