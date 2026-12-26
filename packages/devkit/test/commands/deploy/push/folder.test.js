/**
 * pushFolder: a plain folder put on a branch as a commit on top of what the
 * branch holds, so only what changed is sent. Real git against a real bare repo;
 * the network alone is a stand-in (test/lib/_mirror.js).
 */
const { describe, test, mkTmp, runOk, ownEnv, withEnv, captureWrites } = require('@omega.js/devkit/test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const jetpack = require('fs-jetpack');

const { pushFolder } = require('../../../../src/push-folder.js');
const { NO_TOKEN } = require('../../../../src/deploy.js');
const { parseRemoteUrl, repoUrl } = require('../../../../src/git-remote.js');
const { gitAuthValue } = require('../../../../src/git-auth.js');
const {
  TOKEN, bareMirror, localRemote, mirrorApi, revOf, countOf, treeOf, landForeign, gitCalls, forcedPush,
} = require('../../../lib/_mirror.js');
const { askedStop } = require('../../../lib/_asked-stop.js');

const BRANCH = 'gh-pages';

/**
 * A built site beside the bare repo it is pushed to, and an env whose git reads
 * a config of the case's own, never the developer's.
 * @returns {{ base: string, dir: string, bare: string, env: object }} The world.
 */
function siteWorld() {
  const base = mkTmp('omega-push-world-');
  const dir = path.join(base, 'site');
  jetpack.write(path.join(dir, 'index.html'), '<h1>first</h1>\n');
  jetpack.write(path.join(dir, 'assets', 'app.js'), '// the site\n');
  jetpack.write(path.join(dir, '.nojekyll'), '');
  const bare = bareMirror(base);
  // A push with no stand-in exec reaches the bare repo by git's own rewrite, and no other remote
  jetpack.write(path.join(base, 'gitconfig'), `[user]\n\tname = Fixture\n\temail = fixture@example.com\n[url "${pathToFileURL(bare).href}"]\n\tinsteadOf = https://github.com/acme/acme-web.git\n`);
  return { base, dir, bare, env: ownEnv({ GIT_CONFIG_GLOBAL: path.join(base, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: 'file' }) };
}

/** Have the bare repo answer each push it receives with <line>, and take it or refuse it. */
function answerPushes({ bare }, line, { refuse = false } = {}) {
  const hook = path.join(bare, 'hooks', 'pre-receive');
  jetpack.write(hook, `#!/bin/sh\necho "${line}" >&2\nexit ${refuse ? 1 : 0}\n`);
  fs.chmodSync(hook, 0o755);
}

/**
 * Push the world's site.
 * @param {object} world - From siteWorld().
 * @param {object} [options] - pushFolder's own, over the case's; `calls` collects each git call, `api` is the git data double.
 * @returns {Promise<{ sha: string|null, tree: string, changed: boolean, stopped: string|null }>} pushFolder's answer.
 */
function push({ dir, bare, env }, { calls = [], api = mirrorApi(bare), ...options } = {}) {
  return pushFolder({
    dir, owner: 'acme', name: 'acme-web', branch: BRANCH, message: 'publish', token: TOKEN, env,
    execFn: localRemote(bare, calls), fetchFn: api.fetchFn, ...options,
  });
}

/** Write the site's page, so the next push has a change to carry. */
function edit({ dir }, text) {
  jetpack.write(path.join(dir, 'index.html'), `<h1>${text}</h1>\n`);
}

/** Every path under the site's folder, dotfiles included. */
function filesOf({ dir }) {
  return fs.readdirSync(dir, { recursive: true }).sort();
}

/** An exec whose push fails as git does, with the credential in its message; every other call is real. */
function refusingPush(bare, calls = []) {
  const real = localRemote(bare, calls);
  return (file, args, options) => {
    if (!args.includes('push')) return real(file, args, options);
    calls.push({ file, args, options });
    throw new Error(`Command failed: git push (AUTHORIZATION: basic ${gitAuthValue(TOKEN)}) token=${TOKEN}`);
  };
}

describe('push-folder', () => {
  test('a branch that does not exist is made by the first push, with one commit holding the folder\'s files', async () => {
    const world = siteWorld();

    const pushed = await push(world);

    assert.strictEqual(revOf(world.bare, BRANCH), pushed.sha, 'the answered sha is the branch\'s tip');
    assert.strictEqual(revOf(world.bare, `${BRANCH}^{tree}`), pushed.tree);
    assert.deepStrictEqual({ changed: pushed.changed, stopped: pushed.stopped }, { changed: true, stopped: null });
    assert.strictEqual(countOf(world.bare, BRANCH), '1');
    assert.deepStrictEqual(treeOf(world.bare, BRANCH), ['.nojekyll', 'assets/app.js', 'index.html']);
  });

  test('a large file the branch already holds does not travel again when a small one changed', async () => {
    const world = siteWorld();
    // Random bytes: a file that compressed away would fit under any limit
    fs.writeFileSync(path.join(world.dir, 'photo.jpg'), crypto.randomBytes(1024 * 1024));
    await push(world);
    runOk('git', ['config', 'receive.maxInputSize', '100k'], { cwd: world.bare });

    edit(world, 'second');
    const { sha } = await push(world);

    assert.strictEqual(revOf(world.bare, BRANCH), sha);
    assert.ok(treeOf(world.bare, BRANCH).includes('photo.jpg'), 'and the branch still holds it');
  });

  test('three pushes leave two commits on the branch, and none of them was forced', async () => {
    const world = siteWorld();
    const calls = [];

    await push(world, { calls });
    edit(world, 'second');
    await push(world, { calls });
    edit(world, 'third');
    await push(world, { calls });

    assert.strictEqual(countOf(world.bare, BRANCH), '2');
    assert.strictEqual(gitCalls(calls, 'push').length, 3);
    assert.strictEqual(forcedPush(calls), false, 'a push argv carried a force');
  });

  test('a file deleted from the folder leaves the branch', async () => {
    const world = siteWorld();
    await push(world);

    jetpack.remove(path.join(world.dir, 'assets', 'app.js'));
    await push(world);

    assert.deepStrictEqual(treeOf(world.bare, BRANCH), ['.nojekyll', 'index.html']);
  });

  // With no token of its own, git takes whatever sign-in the machine holds
  test('keepHistory puts each changed push on top of the last one, and needs neither a token nor a git data call', async () => {
    const world = siteWorld();
    const api = mirrorApi(world.bare);

    for (const text of ['first', 'second', 'third']) {
      edit(world, text);
      await push(world, { keepHistory: true, token: null, api });
    }

    assert.strictEqual(countOf(world.bare, BRANCH), '3');
    assert.deepStrictEqual(api.calls, []);
  });

  test('an unchanged folder adds nothing to a branch that keeps its history, and a new commit to one that does not', async () => {
    const world = siteWorld();
    const first = await push(world, { keepHistory: true });
    const calls = [];

    const again = await push(world, { keepHistory: true, calls });

    assert.strictEqual(again.changed, false);
    assert.deepStrictEqual(gitCalls(calls, 'push'), []);
    assert.strictEqual(revOf(world.bare, BRANCH), first.sha);

    const deployed = await push(world);

    assert.notStrictEqual(deployed.sha, first.sha);
    assert.strictEqual(revOf(world.bare, BRANCH), deployed.sha);
  });

  test('a dry run says the folder changed, and moves nothing', async () => {
    const world = siteWorld();
    await push(world);
    edit(world, 'second');
    // A tip with a parent, the one a real push would re-root
    const { sha: tip } = await push(world);
    edit(world, 'third');
    const calls = [];
    const api = mirrorApi(world.bare);

    const planned = await push(world, { dryRun: true, calls, api });

    assert.deepStrictEqual({ changed: planned.changed, sha: planned.sha }, { changed: true, sha: null });
    assert.strictEqual(revOf(world.bare, BRANCH), tip);
    assert.deepStrictEqual(gitCalls(calls, 'push'), []);
    assert.deepStrictEqual(api.calls.filter((call) => call.method !== 'GET'), [], 'the re-root wrote nothing either');
  });

  test('a branch another push moved in between fails naming the repo and the branch, and the other commit stands', async () => {
    const world = siteWorld();
    const { sha: tip } = await push(world);
    edit(world, 'second');
    const real = localRemote(world.bare, []);
    let foreign = null;
    const racing = (file, args, options) => {
      if (args.includes('push')) foreign = landForeign(world.bare, BRANCH, tip);
      return real(file, args, options);
    };

    await assert.rejects(push(world, { execFn: racing }), { message: /^Pushing to acme\/acme-web#gh-pages failed: / });

    assert.strictEqual(revOf(world.bare, BRANCH), foreign);
  });

  for (const [how, refused] of [['lands', false], ['fails', true]]) {
    test(`a push that ${how} leaves no git folder in the pushed folder, and none in the temp folder`, async () => {
      const world = siteWorld();
      const files = filesOf(world);
      const temp = mkTmp('omega-push-temp-');
      const exec = refused ? refusingPush(world.bare) : localRemote(world.bare, []);
      let held = 0;
      const watching = (file, args, options) => {
        held = Math.max(held, fs.readdirSync(temp).length);
        return exec(file, args, options);
      };

      // The process alone holds where its temp folder is, so the case swaps it for the push
      await withEnv({ TMPDIR: temp, TEMP: temp, TMP: temp }, async () => {
        const pushed = push(world, { execFn: watching });
        if (refused) await assert.rejects(pushed);
        else await pushed;
      });

      assert.ok(held > 0, 'the push worked in the temp folder');
      assert.deepStrictEqual(fs.readdirSync(temp), []);
      assert.deepStrictEqual(filesOf(world), files);
    });
  }

  test('a failed push says so without the token or its base64, and no git argument ever held it', async () => {
    const world = siteWorld();
    const calls = [];

    await assert.rejects(push(world, { calls, execFn: refusingPush(world.bare, calls) }), (error) => {
      assert.match(error.message, /^Pushing to acme\/acme-web#gh-pages failed: /);
      for (const secret of [TOKEN, gitAuthValue(TOKEN)]) {
        assert.strictEqual(error.message.includes(secret), false, 'the credential is in the message');
        assert.strictEqual(calls.some((call) => call.args.some((arg) => String(arg).includes(secret))), false, 'the credential is in an argument');
      }
      return true;
    });

    assert.strictEqual(gitCalls(calls, 'push').length, 1);
  });

  // The real git push from here on: a stand-in exec throws by itself, where git answers an exit code
  test('a push the remote refuses fails with the remote\'s reason, its credential scrubbed, and the branch stays', async () => {
    const world = siteWorld();
    const { sha } = await push(world, { execFn: undefined });
    answerPushes(world, `no pushes on Friday (${TOKEN} ${gitAuthValue(TOKEN)})`, { refuse: true });
    edit(world, 'second');

    await assert.rejects(push(world, { execFn: undefined }), (error) => {
      assert.match(error.message, /^Pushing to acme\/acme-web#gh-pages failed: [\s\S]*no pushes on Friday[\s\S]*pre-receive hook declined/);
      for (const secret of [TOKEN, gitAuthValue(TOKEN)]) assert.strictEqual(error.message.includes(secret), false, 'the credential is in the message');
      return true;
    });

    assert.strictEqual(revOf(world.bare, BRANCH), sha);
  });

  test('a push that lands prints the remote\'s own warning', async (t) => {
    const world = siteWorld();
    answerPushes(world, 'warning: photo.jpg is larger than the recommended size');
    const { stdout, stderr, stop } = captureWrites(t);

    const { sha } = await push(world, { execFn: undefined });
    stop();

    assert.strictEqual(revOf(world.bare, BRANCH), sha);
    assert.match([...stdout, ...stderr].join(''), /remote: warning: photo\.jpg is larger than the recommended size/);
  });

  test('a stop ends the wait for a GitHub that never answers, and nothing is pushed', async () => {
    const world = siteWorld();
    const { sha } = await push(world);
    edit(world, 'second');
    const stop = askedStop();
    const calls = [];
    const silent = () => {
      stop.stopNow('SIGTERM');
      return new Promise(() => {});
    };

    await assert.rejects(push(world, { calls, stop, api: { fetchFn: silent } }), { stopped: 'SIGTERM', exitCode: 143 });

    assert.deepStrictEqual(gitCalls(calls, 'push'), []);
    assert.strictEqual(revOf(world.bare, BRANCH), sha);
  });

  test('no token refuses with the one no-token line, before any git runs', async () => {
    const world = siteWorld();
    const calls = [];

    await assert.rejects(push(world, { token: null, calls }), { message: NO_TOKEN });

    assert.match(NO_TOKEN, /GH_TOKEN[\s\S]*gh auth login/);
    assert.deepStrictEqual(calls, []);
  });

  for (const [folder, clear] of [
    ['an empty folder', ({ dir }) => jetpack.dir(dir, { empty: true })],
    ['a folder whose files are all ignored', ({ dir }) => jetpack.write(path.join(dir, '.gitignore'), '*\n')],
  ]) {
    for (const dryRun of [false, true]) {
      test(`${folder} is refused${dryRun ? ' on a dry run' : ''}, naming it and the repo, and the branch keeps its files`, async () => {
        const world = siteWorld();
        await push(world);
        clear(world);
        const api = mirrorApi(world.bare);

        await assert.rejects(push(world, { dryRun, api }), {
          message: `Pushing to acme/acme-web#gh-pages refused: ${world.dir} has no file git would take, and an empty push would clear the branch`,
        });

        assert.deepStrictEqual(treeOf(world.bare, BRANCH), ['.nojekyll', 'assets/app.js', 'index.html']);
        assert.deepStrictEqual(api.calls, [], 'the branch was not re-rooted either');
      });
    }
  }

  test('a folder that is not there is refused naming it and the repo, before any git runs', async () => {
    const world = siteWorld();
    jetpack.remove(world.dir);
    const calls = [];

    await assert.rejects(push(world, { calls }), { message: `Pushing to acme/acme-web#gh-pages refused: there is no folder at ${world.dir}` });

    assert.deepStrictEqual(calls, []);
  });

  test('repoUrl is the form parseRemoteUrl reads back', () => {
    assert.deepStrictEqual(parseRemoteUrl(repoUrl('acme', 'acme-web')), { owner: 'acme', repo: 'acme-web' });
  });
});
