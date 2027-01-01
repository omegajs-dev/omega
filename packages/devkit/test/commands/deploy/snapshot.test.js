// Unit tests for src/deploy-snapshot.js: the snapshot half of the ONE deploy lane.
//
// REAL git against a REAL bare repo in a temp dir, because what is being pinned is
// git's own behavior. Only the network is a stand-in (test/lib/_mirror.js).

const {
  describe, test, mkTmp, run, runOk, start, applyEnv, ownEnv, verbEnv, writeTree, happensWithin, SPAWN_TIMEOUT,
} = require('@omega.js/devkit/test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const jetpack = require('fs-jetpack');
const JSON5 = require('json5');
const { pushSnapshot } = require('../../../src/deploy-snapshot.js');
const { gitAuthEnv, gitAuthValue, scrubToken } = require('../../../src/git-auth.js');
const {
  TOKEN, bareMirror, localRemote, mirrorApi, revOf, countOf, treeOf, landForeign, forcedPush,
} = require('../../lib/_mirror.js');

const DEPLOY = require.resolve('../../../src/deploy.js');

// Each repo here names its own author, so git reads nobody's name, signing key, hooks folder or credentials
applyEnv({ HOME: mkTmp('omega-snapshot-home-'), XDG_CONFIG_HOME: undefined, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1' });

/**
 * A monorepo-shaped fixture: an enclosing repo, a brand folder nested inside
 * it, ignored files at both levels, an untracked staging folder, and the bare
 * repo the snapshot is pushed to.
 * @returns {{ base: string, repo: string, brandRoot: string, bare: string }} The fixture.
 */
function buildFixture() {
  const base = mkTmp('omega-snapshot-');
  const repo = path.join(base, 'repo');
  const brandRoot = path.join(repo, 'brands', 'playground');

  jetpack.write(path.join(repo, '.gitignore'), 'node_modules/\n*.log\n');
  jetpack.write(path.join(repo, 'packages', 'framework.js'), '// the enclosing repo, which never rides\n');
  jetpack.write(path.join(brandRoot, 'package.json'), '{ "name": "playground" }\n');
  jetpack.write(path.join(brandRoot, '.gitignore'), 'dist/\n.omega/\n');
  jetpack.write(path.join(brandRoot, 'src', 'app.js'), '// brand source\n');

  runOk('git', ['init', '-q', '-b', 'main'], { cwd: repo });
  runOk('git', ['config', 'user.email', 'snapshot@example.com'], { cwd: repo });
  runOk('git', ['config', 'user.name', 'Snapshot Test'], { cwd: repo });
  runOk('git', ['add', '-A'], { cwd: repo });
  runOk('git', ['commit', '-qm', 'fixture'], { cwd: repo });

  // After the commit: the files a deploy produces and git has never seen. The
  // staged tarballs and the regenerated lockfile are untracked-not-ignored, so
  // they ride; the ignored ones never do.
  jetpack.write(path.join(brandRoot, 'omega_modules', 'omega.js-liba-1.0.0.tgz'), 'tarball\n');
  jetpack.write(path.join(brandRoot, 'package-lock.json'), '{ "lockfileVersion": 3 }\n');
  jetpack.write(path.join(brandRoot, 'debug.log'), 'ignored by the repo root\n');
  jetpack.write(path.join(brandRoot, 'dist', 'out.js'), '// ignored by the brand\n');

  return { base, repo, brandRoot, bare: bareMirror(base) };
}

/** Expect the recorded `verb` call to carry the credential and never the temporary index. */
function expectAuthed(t, calls, verb) {
  const call = calls.find((each) => each.args[0] === verb);
  assert.strictEqual(call.options.env.GIT_CONFIG_VALUE_0, `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${TOKEN}`).toString('base64')}`, `the ${verb} carries the credential`);
  assert.strictEqual('GIT_INDEX_FILE' in call.options.env, false, `the ${verb} carries the temporary index`);
}

/**
 * Push the fixture brand to the bare mirror's `ref`, recording every exec call;
 * `api` is the git data double the re-root talks to.
 */
function pushTo(brandRoot, bare, ref, calls = [], api = mirrorApi(bare)) {
  return pushSnapshot({ brandRoot, owner: 'acme', repo: 'acme-omega', ref, token: TOKEN, execFn: localRemote(bare, calls), fetchFn: api.fetchFn });
}

/** The `METHOD /route` of every call the git data double answered. */
function routesOf(api) {
  return api.calls.map((call) => `${call.method} ${call.route}`);
}

// ─── The staged set rides by force ───

/** Push the fixture brand with the staged set a linked deploy requires. */
function pushStaged(brandRoot, bare, required = ['omega_modules', 'package-lock.json']) {
  return pushSnapshot({
    brandRoot, owner: 'acme', repo: 'acme-omega', ref: 'main', token: TOKEN, require: required, execFn: localRemote(bare, []), fetchFn: mirrorApi(bare).fetchFn,
  });
}

// ─── The resolved company layer ───

/**
 * Give the fixture brand a company layer and push it under that machine's home.
 * @param {{ base: string, brandRoot: string, bare: string }} fixture - From buildFixture().
 * @param {object} [tree] - More files for the parent's `company/` tree, by relative path.
 */
async function pushWithCompany({ base, brandRoot, bare }, tree = {}) {
  // A parent brand carrying a company/ tree, plus the machine registry line its
  // own runs write: exactly what the dispatching machine has and a runner lacks.
  const parentRoot = path.join(base, 'parent');
  jetpack.write(path.join(parentRoot, 'config', 'omega.json5'), `{ brand: { id: 'acme-co', name: 'Acme Co', url: 'https://acme.test', images: { wordmark: '/wordmark.png' } }, company: { id: 'self' }, cloud: { config: { apiKey: 'acme-co-web-key', projectId: 'acme-co-prod' } } }`);
  jetpack.write(path.join(parentRoot, 'company', 'config', 'omega.json5'), `{ monitoring: { providers: { sentry: { org: 'acme-co' } } } }`);
  for (const [file, content] of Object.entries(tree)) jetpack.write(path.join(parentRoot, 'company', file), content);
  jetpack.write(path.join(brandRoot, 'config', 'omega.json5'), `{ brand: { id: 'playground', name: 'Playground' }, company: { id: 'acme-co' } }`);

  const home = path.join(base, 'home');
  jetpack.write(path.join(home, 'brands.json'), JSON.stringify({ 'acme-co': { root: parentRoot, name: 'Acme Co', url: 'https://acme.test' } }));

  await pushSnapshot({
    brandRoot,
    owner: 'omegajs-dev',
    repo: 'playground-omega',
    ref: 'main',
    token: TOKEN,
    execFn: localRemote(bare, []),
    fetchFn: mirrorApi(bare).fetchFn,
    env: ownEnv({ OMEGA_HOME: home }),
  });
}

// ─── A deploy asked to stop during its push ───

// A deploy in a process of its own: the steps ahead of the push are let through,
// GitHub's answers come from the bare repo, and each request is printed.
const DEPLOYING = `const { execFileSync } = require('node:child_process');
const { deployViaDispatch } = require(${JSON.stringify(DEPLOY)});
const pass = () => {};
const tip = () => {
  try { return execFileSync('git', ['rev-parse', '--verify', '--quiet', 'refs/heads/omega-deploy'], { cwd: process.env.MIRROR, encoding: 'utf8' }).trim(); } catch { return null; }
};
deployViaDispatch({
  workflow: 'web-build.yml', owner: 'acme', repo: 'acme-omega', dir: process.cwd(), env: process.env,
  steps: { origin: pass, lockfile: pass, defaultBranch: async () => 'main', heal: async () => 'main', behind: pass, workflows: async () => ({ pushed: [], sha: null }) },
  fetchFn: async (url, { method = 'GET' } = {}) => {
    console.log('request ' + method + ' ' + url);
    if (method === 'POST') return new Response(null, { status: 204 });
    const sha = tip();
    return sha ? Response.json({ object: { sha } }) : Response.json({ message: 'Not Found' }, { status: 404 });
  },
}).catch((error) => { console.error(error.message); process.exitCode = error.exitCode || 1; });`;

/**
 * Start that deploy on a brand of its own, and wait until the mirror holds its push.
 * @param {object} t - The case; its end ends whatever of the run is left
 * @returns {Promise<{ run: object, bare: string, answer: function(): void }>} The deploy, the mirror, and the end of the hold
 */
async function deployHeldInPush(t) {
  const base = mkTmp('omega-snapshot-stop-');
  const bare = bareMirror(base);
  // Says it is there, then waits for the file `answer`, as a slow remote does
  jetpack.write(path.join(bare, 'hooks', 'pre-receive'), '#!/bin/sh\n: > "$HOLD/holding"\nwhile [ ! -e "$HOLD/answer" ]; do sleep 0.05; done\n');
  fs.chmodSync(path.join(bare, 'hooks', 'pre-receive'), 0o755);
  jetpack.write(path.join(base, 'gitconfig'), `[user]\n\tname = Fixture\n\temail = fixture@example.com\n[url "${bare}"]\n\tinsteadOf = https://github.com/acme/acme-omega.git\n`);
  const env = verbEnv({
    GH_TOKEN: TOKEN, MIRROR: bare, HOLD: base,
    GIT_CONFIG_GLOBAL: path.join(base, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: 'file',
  }, (key) => key.startsWith('GIT_'));

  const brandRoot = writeTree({
    'package.json': '{ "name": "acme", "private": true }\n',
    'config/omega.json5': "{ brand: { id: 'acme', name: 'Acme' }, repo: { owner: 'acme' }, targets: { web: { type: 'web' } } }\n",
  }, 'omega-snapshot-brand-');
  for (const args of [['init', '-q', '-b', 'main'], ['add', '-A'], ['commit', '-qm', 'fixture']]) runOk('git', args, { cwd: brandRoot, env });

  const answer = () => jetpack.write(path.join(base, 'answer'), '');
  const deploy = start(process.execPath, ['-e', DEPLOYING], { cwd: brandRoot, env, detached: true, timeout: SPAWN_TIMEOUT * 2 });
  t.after(async () => {
    answer();
    await deploy.end('SIGKILL');
  });
  await t.waitFor(() => assert.ok(fs.existsSync(path.join(base, 'holding')), deploy.output()), { timeout: SPAWN_TIMEOUT });
  return { run: deploy, bare, answer };
}

// ─── The composed workflows on the default branch ───
// The ONE write a deploy makes outside the deploy branch, and nothing ELSE of the
// developer's tree ever goes there. Written through the git DATA api, so no working
// tree, index or local branch is touched on either side.

/**
 * A brand folder carrying composed workflows and nothing else.
 * @param {object} files - `{ 'web-build.yml': 'contents' }`.
 * @returns {string} The brand root.
 */
function brandWithWorkflows(files) {
  const brandRoot = mkTmp('omega-workflows-');
  for (const [name, content] of Object.entries(files)) {
    jetpack.write(path.join(brandRoot, '.github', 'workflows', name), content);
  }
  return brandRoot;
}

/**
 * GitHub's contents + git-data routes, in memory: what the branch holds, what
 * its head is, and every call made against it.
 *
 * @param {object} options - `held` is the branch's files (`null` per name = a
 *   404), and `head` is its head sha (`null` = an empty repo, which answers the
 *   ref read with GitHub's own 409 `Git Repository is empty.`).
 * @returns {{ fetchFn: Function, calls: object[], written: object }} The double.
 */
function githubDouble({ held = {}, head = 'head0000000000' } = {}) {
  const calls = [];
  const written = { blobs: [], tree: null, commit: null, ref: null };
  const answer = (status, body) => ({
    status,
    json: async () => body,
    text: async () => JSON.stringify(body || ''),
    statusText: String(status),
  });

  const fetchFn = async (url, init = {}) => {
    const route = url.replace('https://api.github.com/repos/acme/acme-omega', '');
    const method = init.method || 'GET';
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ method, route, body });

    // The workflows DIRECTORY lists every file the branch holds there; an empty
    // repo answers the listing with a 404 like any other contents read.
    if (route.split('?')[0] === '/contents/.github/workflows') {
      const listed = Object.keys(held).filter((name) => held[name] !== null && held[name] !== undefined);
      return head
        ? answer(200, listed.map((name) => ({ name, path: `.github/workflows/${name}`, type: 'file' })))
        : answer(404, { message: 'This repository is empty.' });
    }
    if (route.startsWith('/contents/')) {
      const name = route.split('/').pop().split('?')[0];
      return held[name] === undefined || held[name] === null
        ? answer(404, { message: 'Not Found' })
        : answer(200, { content: Buffer.from(held[name]).toString('base64'), sha: `blob-${name}` });
    }
    if (route.startsWith('/git/ref/heads/')) {
      return head ? answer(200, { object: { sha: head } }) : answer(409, { message: 'Git Repository is empty.' });
    }
    if (route.startsWith('/git/commits/')) {
      return answer(200, { tree: { sha: 'tree-of-head' } });
    }
    if (route === '/git/blobs') {
      written.blobs.push(Buffer.from(body.content, 'base64').toString('utf8'));
      return answer(201, { sha: `blob-${written.blobs.length}` });
    }
    if (route === '/git/trees') {
      written.tree = body;
      return answer(201, { sha: 'tree-new' });
    }
    if (route === '/git/commits') {
      written.commit = body;
      return answer(201, { sha: 'commit-new-0000' });
    }
    if (route.startsWith('/git/refs')) {
      written.ref = { method, route, body };
      return answer(method === 'POST' ? 201 : 200, {});
    }

    throw new Error(`the double was asked for ${method} ${route}`);
  };

  return { fetchFn, calls, written };
}

describe('deploy-snapshot', () => {
  test('the pushed commit\'s root IS the brand folder, ignored files absent, staged files present', async (t) => {
    const { repo, brandRoot, bare } = buildFixture();
    const calls = [];
    const status = () => runOk('git', ['status', '--porcelain'], { cwd: repo });
    const before = status();

    const sha = await pushSnapshot({
      brandRoot,
      owner: 'omegajs-dev',
      repo: 'playground-omega',
      ref: 'main',
      token: TOKEN,
      message: 'chore(deploy): snapshot',
      // What a LINKED brand's deploy staged, and therefore what this push exists
      // to carry
      require: ['omega_modules', 'package-lock.json'],
      execFn: localRemote(bare, calls),
      fetchFn: mirrorApi(bare).fetchFn,
    });

    assert.match(sha, /^[0-9a-f]{40}$/, 'the pushed sha comes back');
    assert.strictEqual(runOk('git', ['rev-parse', 'main'], { cwd: bare }).trim(), sha, 'the mirror ref points at it');

    // The brand folder is the ROOT of the pushed tree: no brands/playground prefix
    assert.deepStrictEqual(treeOf(bare, 'main'), [
      '.gitignore',
      'omega_modules/omega.js-liba-1.0.0.tgz',
      'package-lock.json',
      'package.json',
      'src/app.js',
    ]);

    // A mirror carries no history of the repo it was cut from
    assert.strictEqual(runOk('git', ['rev-list', '--count', 'main'], { cwd: bare }).trim(), '1');

    // Nothing local moved: no branch, no index change, no working-tree change
    assert.strictEqual(status(), before, 'the working tree is exactly as it was');
    assert.strictEqual(runOk('git', ['branch', '--list'], { cwd: repo }).trim(), '* main', 'no snapshot branch was created');

    // The token travels in the env, never in argv
    for (const call of calls) {
      assert.strictEqual(call.args.some((arg) => String(arg).includes(TOKEN)), false, `a ${call.file} argument carried the token`);
    }
    const push = calls.find((call) => call.args[0] === 'push');
    assert.strictEqual(push.options.env.GIT_CONFIG_VALUE_0, `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${TOKEN}`).toString('base64')}`, 'the basic form git over https accepts');
    expectAuthed(t, calls, 'ls-remote');
  });

  // this lane and the web deploy's gh-pages push both push to a repo their
  // checkout is not authenticated for. One helper spells the delivery and the
  // redaction, so a credential cannot leak out of a lane that forgot a rule the
  // other one kept.
  test('git-auth: the credential travels as config env, and a scrub covers both its forms', () => {
    assert.deepStrictEqual(gitAuthEnv(TOKEN), {
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader',
      GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${TOKEN}`).toString('base64')}`,
    });

    // No token, no half-set config: git asks for credentials itself.
    assert.deepStrictEqual(gitAuthEnv(null), {});
    assert.deepStrictEqual(gitAuthEnv(''), {});

    const said = scrubToken(`fatal: https://x-access-token:${TOKEN}@github.com (${gitAuthValue(TOKEN)})`, TOKEN);
    assert.strictEqual(said.includes(TOKEN), false, 'the raw token is scrubbed');
    assert.strictEqual(said.includes(gitAuthValue(TOKEN)), false, 'and so is the base64 the header carries');
    assert.strictEqual(scrubToken('fatal: nothing secret here', null), 'fatal: nothing secret here', 'no token, nothing to scrub');
  });

  test('a failed snapshot push is rethrown with the token scrubbed out of git\'s message', async () => {
    const { brandRoot, bare } = buildFixture();
    const real = localRemote(bare, []);

    const failing = (file, args, options) => {
      if (args[0] === 'push') {
        throw new Error(`Command failed: git push (AUTHORIZATION: basic ${gitAuthValue(TOKEN)}) token=${TOKEN}`);
      }
      return real(file, args, options);
    };

    let thrown = null;
    try {
      await pushSnapshot({ brandRoot, owner: 'acme', repo: 'acme-omega', ref: 'main', token: TOKEN, execFn: failing, fetchFn: mirrorApi(bare).fetchFn });
    } catch (error) {
      thrown = error;
    }

    assert.match(thrown.message, /^Pushing to acme\/acme-omega#main failed: /, 'the failure names the mirror and the ref it was pushing to');
    assert.strictEqual(thrown.message.includes(TOKEN), false, 'the raw token never reaches the message');
    assert.strictEqual(thrown.message.includes(gitAuthValue(TOKEN)), false, 'and neither does its base64');
  });

  test('the folder the temporary index sat in is gone after a push that lands and after one whose push throws', async () => {
    for (const refused of [false, true]) {
      const { brandRoot, bare } = buildFixture();
      const real = localRemote(bare, []);
      const folders = new Set();
      const watching = (file, args, options) => {
        const index = options?.env?.GIT_INDEX_FILE;
        if (index) {
          folders.add(path.dirname(index));
          assert.strictEqual(fs.existsSync(path.dirname(index)), true, 'the folder stands while git writes the index');
        }
        if (refused && args[0] === 'push') throw new Error('Command failed: git push');
        return real(file, args, options);
      };

      const pushed = pushSnapshot({ brandRoot, owner: 'acme', repo: 'acme-omega', ref: 'main', token: TOKEN, execFn: watching, fetchFn: mirrorApi(bare).fetchFn });
      if (refused) await assert.rejects(pushed, { message: /^Pushing to acme\/acme-omega#main failed: / });
      else await pushed;

      assert.strictEqual(folders.size, 1, 'one folder holds the index for the whole push');
      const [folder] = folders;
      assert.match(path.basename(folder), /^omega-snapshot-/);
      assert.strictEqual(fs.existsSync(folder), false, `${folder} is left behind, push refused: ${refused}`);
    }
  });

  test('a second snapshot parents on the first and fast-forwards the mirror, with no force push', async (t) => {
    const { brandRoot, bare } = buildFixture();
    const calls = [];

    const first = await pushTo(brandRoot, bare, 'main', calls);
    jetpack.write(path.join(brandRoot, 'src', 'app.js'), '// edited after the first snapshot\n');
    const second = await pushTo(brandRoot, bare, 'main', calls);

    assert.notStrictEqual(second, first, 'a new tree is a new commit');
    assert.strictEqual(revOf(bare, 'main'), second, 'the mirror moved to it');
    assert.strictEqual(revOf(bare, 'main^'), first, 'its parent is the first snapshot');
    assert.strictEqual(countOf(bare, 'main'), '2');
    assert.strictEqual(forcedPush(calls), false, 'a push argv carried a force');
    // Only a chained snapshot fetches: the first found no tip to fetch
    expectAuthed(t, calls, 'fetch');
  });

  test('a fresh clone holding none of the earlier snapshots still chains on the re-rooted remote tip', async () => {
    const { base, repo, brandRoot, bare } = buildFixture();
    await pushTo(brandRoot, bare, 'omega-deploy');
    jetpack.write(path.join(brandRoot, 'src', 'app.js'), '// edited after the first snapshot\n');
    const tip = await pushTo(brandRoot, bare, 'omega-deploy');

    // --no-local clones over the transport, so only reachable objects arrive
    const clone = path.join(base, 'clone');
    runOk('git', ['clone', '-q', '--no-local', repo, clone], { cwd: base });
    runOk('git', ['config', 'user.email', 'snapshot@example.com'], { cwd: clone });
    runOk('git', ['config', 'user.name', 'Snapshot Test'], { cwd: clone });
    const cloneBrand = path.join(clone, 'brands', 'playground');
    const held = run('git', ['cat-file', '-e', tip], { cwd: clone }).status === 0;
    assert.strictEqual(held, false, 'the clone already held the remote tip');

    const api = mirrorApi(bare);
    const third = await pushTo(cloneBrand, bare, 'omega-deploy', [], api);

    assert.strictEqual(revOf(bare, 'omega-deploy'), third, 'the mirror moved to it');
    assert.strictEqual(revOf(bare, 'omega-deploy^'), api.created[0], 'its parent is the root the re-root created');
    assert.strictEqual(revOf(bare, 'omega-deploy^^{tree}'), revOf(bare, `${tip}^{tree}`), 'a root carrying the remote tip\'s tree');
    assert.strictEqual(countOf(bare, 'omega-deploy'), '2');
    assert.deepStrictEqual(treeOf(bare, 'omega-deploy'), ['.gitignore', 'package.json', 'src/app.js'], 'the clone\'s brand folder is the root');
  });

  test('a tip left by an older parentless snapshot becomes the next snapshot\'s parent', async () => {
    const { base, brandRoot, bare } = buildFixture();

    // A commit built inside the mirror by hand, so the developer's repo has
    // never held it.
    const env = { ...process.env, GIT_INDEX_FILE: path.join(base, 'old-snapshot.index') };
    const inBare = (args) => runOk('git', ['--git-dir', bare, '--work-tree', brandRoot, ...args], { cwd: brandRoot, env }).trim();
    runOk('git', ['config', 'user.email', 'snapshot@example.com'], { cwd: bare });
    runOk('git', ['config', 'user.name', 'Snapshot Test'], { cwd: bare });
    inBare(['add', '-A']);
    const old = inBare(['commit-tree', inBare(['write-tree']), '-m', 'chore(deploy): snapshot']);
    inBare(['update-ref', 'refs/heads/omega-deploy', old]);

    const calls = [];
    const api = mirrorApi(bare);
    const next = await pushTo(brandRoot, bare, 'omega-deploy', calls, api);

    // A parentless tip is already a root: read, never rewritten
    assert.deepStrictEqual(routesOf(api), ['GET /git/ref/heads/omega-deploy', `GET /git/commits/${old}`]);
    assert.strictEqual(revOf(bare, 'omega-deploy'), next, 'the mirror moved to it');
    assert.strictEqual(revOf(bare, 'omega-deploy^'), old, 'its parent is the old parentless tip');
    assert.strictEqual(countOf(bare, 'omega-deploy'), '2');
    assert.strictEqual(forcedPush(calls), false, 'a push argv carried a force');
  });

  test('a remote tip with a parent is re-rooted on its own tree server-side, and the snapshot chains on that root, unforced', async () => {
    const { brandRoot, bare } = buildFixture();
    const first = await pushTo(brandRoot, bare, 'omega-deploy');
    jetpack.write(path.join(brandRoot, 'src', 'app.js'), '// the second snapshot\n');
    const tip = await pushTo(brandRoot, bare, 'omega-deploy');
    assert.strictEqual(revOf(bare, 'omega-deploy^'), first, 'the fixture tip has a parent');
    const tipTree = revOf(bare, `${tip}^{tree}`);

    jetpack.write(path.join(brandRoot, 'src', 'app.js'), '// the third snapshot\n');
    const calls = [];
    const api = mirrorApi(bare);
    const next = await pushTo(brandRoot, bare, 'omega-deploy', calls, api);

    assert.deepStrictEqual(routesOf(api), [
      'GET /git/ref/heads/omega-deploy',
      `GET /git/commits/${tip}`,
      'POST /git/commits',
      'PATCH /git/refs/heads/omega-deploy',
      // A ref that already answers the root takes one confirming read
      'GET /git/ref/heads/omega-deploy',
    ]);
    const create = api.calls[2].body;
    assert.deepStrictEqual(create.parents, [], 'the root has no parent');
    assert.strictEqual(create.tree, tipTree, 'and the tip\'s own tree: no bytes move');
    assert.deepStrictEqual(api.calls[3].body, { sha: api.created[0], force: true }, 'the ref is forced onto the root');

    assert.strictEqual(revOf(bare, 'omega-deploy'), next, 'the mirror moved to the new snapshot');
    assert.strictEqual(revOf(bare, 'omega-deploy^'), api.created[0], 'its parent is the created root');
    assert.strictEqual(countOf(bare, 'omega-deploy'), '2', 'the ref holds the root and the new snapshot');
    assert.strictEqual(forcedPush(calls), false, 'a push argv carried a force');
  });

  test('after three snapshots in a row the branch holds the last two, each under its own message', async () => {
    const { brandRoot, bare } = buildFixture();
    const messages = ['a', 'b', 'c'].map((digit) => `chore(checks): snapshot ${digit.repeat(40)}`);

    for (const message of messages) {
      await pushSnapshot({
        brandRoot, owner: 'acme', repo: 'acme-omega', ref: 'omega-checks', token: TOKEN, message, execFn: localRemote(bare, []), fetchFn: mirrorApi(bare).fetchFn,
      });
    }

    assert.deepStrictEqual(runOk('git', ['log', '--format=%s', 'omega-checks'], { cwd: bare }).trim().split('\n'), [messages[2], messages[1]]);
  });

  test('no deploy ref on the mirror (a 404, or an empty repo\'s 409): the re-root writes nothing, and the first snapshot is parentless', async () => {
    for (const [answered, empty] of [['404', false], ['409', true]]) {
      const { brandRoot, bare } = buildFixture();
      const api = mirrorApi(bare, { empty });

      const sha = await pushTo(brandRoot, bare, 'omega-deploy', [], api);

      assert.deepStrictEqual(routesOf(api), ['GET /git/ref/heads/omega-deploy'], `one ref read, answered ${answered}, and no write`);
      assert.strictEqual(revOf(bare, 'omega-deploy'), sha, `the push after the ${answered} landed`);
      assert.strictEqual(countOf(bare, 'omega-deploy'), '1', `with no parent after the ${answered}`);
    }
  });

  test('a re-root write GitHub refuses rejects naming the step, token scrubbed, and pushes nothing', async () => {
    const said = {};
    for (const [step, named] of [['create', /commit/i], ['patch', /ref/i]]) {
      const { brandRoot, bare } = buildFixture();
      await pushTo(brandRoot, bare, 'omega-deploy');
      jetpack.write(path.join(brandRoot, 'src', 'app.js'), '// the second snapshot\n');
      const tip = await pushTo(brandRoot, bare, 'omega-deploy');

      const calls = [];
      await assert.rejects(pushTo(brandRoot, bare, 'omega-deploy', calls, mirrorApi(bare, { refuse: step })), (error) => {
        said[step] = error.message;
        assert.match(error.message, named, `the refused ${step} is named`);
        assert.strictEqual(error.message.includes(TOKEN), false, `the raw token never reaches the ${step} message`);
        return true;
      });

      assert.strictEqual(calls.some((call) => call.args[0] === 'push'), false, `a push ran after the refused ${step}`);
      assert.strictEqual(revOf(bare, 'omega-deploy'), tip, `the ref still holds the tip after the refused ${step}`);
    }
    assert.notStrictEqual(said.create, said.patch, 'each refusal names its own step');
  });

  test('a ref read that trails the re-root is polled until it answers the root, and only then fetched', async () => {
    const { brandRoot, bare } = buildFixture();
    await pushTo(brandRoot, bare, 'omega-deploy');
    jetpack.write(path.join(brandRoot, 'src', 'app.js'), '// the second snapshot\n');
    await pushTo(brandRoot, bare, 'omega-deploy');

    jetpack.write(path.join(brandRoot, 'src', 'app.js'), '// the third snapshot\n');
    const api = mirrorApi(bare, { lag: 2 });
    const real = localRemote(bare, []);
    // The git calls join the API log, so the order of the two is one list
    const execFn = (file, args, options) => {
      api.calls.push({ method: 'git', route: args[0] });
      return real(file, args, options);
    };
    const next = await pushSnapshot({ brandRoot, owner: 'acme', repo: 'acme-omega', ref: 'omega-deploy', token: TOKEN, execFn, fetchFn: api.fetchFn, refWait: { delayMs: 0 } });

    const routes = routesOf(api);
    const between = routes.slice(routes.indexOf('PATCH /git/refs/heads/omega-deploy'), routes.indexOf('git fetch'));
    assert.strictEqual(routes.includes('git fetch'), true, 'the root was fetched');
    assert.strictEqual(between.filter((route) => route === 'GET /git/ref/heads/omega-deploy').length >= 3, true, `two stale reads and the one that answers the root, before the fetch (got ${JSON.stringify(routes)})`);
    assert.strictEqual(revOf(bare, 'omega-deploy'), next, 'the mirror moved to the new snapshot');
    assert.strictEqual(revOf(bare, 'omega-deploy^'), api.created[0], 'its parent is the created root');
    assert.strictEqual(countOf(bare, 'omega-deploy'), '2');
  });

  test('a ref that never answers the re-rooted root rejects naming the ref and the root it waited for, and pushes nothing', async () => {
    const { brandRoot, bare } = buildFixture();
    await pushTo(brandRoot, bare, 'omega-deploy');
    jetpack.write(path.join(brandRoot, 'src', 'app.js'), '// the second snapshot\n');
    await pushTo(brandRoot, bare, 'omega-deploy');
    const api = mirrorApi(bare, { lag: Infinity });
    const calls = [];

    await assert.rejects(pushSnapshot({
      brandRoot, owner: 'acme', repo: 'acme-omega', ref: 'omega-deploy', token: TOKEN,
      execFn: localRemote(bare, calls), fetchFn: api.fetchFn, refWait: { attempts: 3, delayMs: 0 },
    }), (error) => {
      assert.match(error.message, /acme\/acme-omega#omega-deploy/, 'the ref it waited on');
      assert.strictEqual(error.message.includes(api.created[0].slice(0, 7)), true, `the root it waited for (got ${error.message})`);
      assert.strictEqual(error.message.includes(TOKEN), false, 'the raw token never reaches the message');
      return true;
    });

    assert.strictEqual(calls.some((call) => call.args[0] === 'push'), false, 'a push ran after the wait ran out');
  });

  test('an unchanged brand still lands a new snapshot and returns its sha', async () => {
    const { brandRoot, bare } = buildFixture();

    const first = await pushTo(brandRoot, bare, 'main');
    const second = await pushTo(brandRoot, bare, 'main');

    assert.notStrictEqual(second, first, 'the same tree is still a new commit');
    assert.strictEqual(revOf(bare, 'main'), second, 'the returned sha is the one that landed');
    assert.strictEqual(revOf(bare, 'main^'), first, 'chained on the first');
  });

  test('a ref moved between the tip read and the push fails naming the mirror, and the foreign commit stands', async () => {
    const { brandRoot, bare } = buildFixture();
    const first = await pushTo(brandRoot, bare, 'main');
    jetpack.write(path.join(brandRoot, 'src', 'app.js'), '// edited after the first snapshot\n');

    // A concurrent deploy lands its own commit on the ref right before this push
    const real = localRemote(bare, []);
    let foreign = null;
    const racing = (file, args, options) => {
      if (args[0] === 'push') foreign = landForeign(bare, 'main', first);
      return real(file, args, options);
    };

    let thrown = null;
    try {
      await pushSnapshot({ brandRoot, owner: 'acme', repo: 'acme-omega', ref: 'main', token: TOKEN, execFn: racing, fetchFn: mirrorApi(bare).fetchFn });
    } catch (error) {
      thrown = error;
    }

    assert.match(thrown && thrown.message, /^Pushing to acme\/acme-omega#main failed: /, 'the push failed naming the mirror and the ref');
    assert.strictEqual(thrown.message.includes(TOKEN), false, 'the raw token never reaches the message');
    assert.strictEqual(thrown.message.includes(gitAuthValue(TOKEN)), false, 'and neither does its base64');
    assert.strictEqual(revOf(bare, 'main'), foreign, 'the concurrent deploy\'s commit was not overwritten');
  });

  test('a stop during the snapshot push lets the push land, then ends the deploy before any dispatch', { skip: process.platform === 'win32' && 'no signal reaches a process on Windows', timeout: SPAWN_TIMEOUT * 3 }, async (t) => {
    const { run: deploy, bare, answer } = await deployHeldInPush(t);

    deploy.child.kill('SIGTERM');
    const ended = await happensWithin(t, () => assert.ok(deploy.child.exitCode !== null || deploy.child.signalCode !== null), { timeout: 1500, interval: 100 });
    answer();
    const { status } = await deploy.done;

    assert.strictEqual(ended, false, `the deploy ended while its push was still going\n${deploy.output()}`);
    assert.strictEqual(status, 143, deploy.output());
    assert.deepStrictEqual(treeOf(bare, 'omega-deploy'), ['config/omega.json5', 'package.json']);
    assert.doesNotMatch(deploy.stdout(), /request POST/, 'the workflow was dispatched after the stop');
  });

  test('chained pushes leave the developer\'s tree, index, branches and refs exactly as they were', async () => {
    const { repo, brandRoot, bare } = buildFixture();
    const state = () => ({
      status: runOk('git', ['status', '--porcelain'], { cwd: repo }),
      index: runOk('git', ['ls-files', '--stage'], { cwd: repo }),
      branches: runOk('git', ['branch', '--list'], { cwd: repo }),
      refs: runOk('git', ['for-each-ref'], { cwd: repo }),
    });
    const before = state();

    await pushTo(brandRoot, bare, 'omega-deploy');
    await pushTo(brandRoot, bare, 'omega-deploy');

    assert.deepStrictEqual(state(), before);
  });

  test('a tip read that fails for any reason but a missing ref is rethrown naming the mirror, token scrubbed', async () => {
    const { brandRoot, bare } = buildFixture();
    const real = localRemote(bare, []);

    const failing = (file, args, options) => {
      if (args[0] === 'ls-remote') {
        throw new Error(`Command failed: git ls-remote (AUTHORIZATION: basic ${gitAuthValue(TOKEN)}) token=${TOKEN}`);
      }
      return real(file, args, options);
    };

    let thrown = null;
    try {
      await pushSnapshot({ brandRoot, owner: 'acme', repo: 'acme-omega', ref: 'main', token: TOKEN, execFn: failing, fetchFn: mirrorApi(bare).fetchFn });
    } catch (error) {
      thrown = error;
    }

    assert.match(thrown && thrown.message, /Reading acme\/acme-omega#main failed/, 'the failure names the mirror and ref it was reading');
    assert.strictEqual(thrown.message.includes(TOKEN), false, 'the raw token never reaches the message');
    assert.strictEqual(thrown.message.includes(gitAuthValue(TOKEN)), false, 'and neither does its base64');
  });

  test('a brand that IS its own repo snapshots its whole tree', async () => {
    const { repo, bare } = buildFixture();

    const sha = await pushSnapshot({
      brandRoot: repo, owner: 'acme', repo: 'acme-omega', ref: 'omega-deploy', token: TOKEN, execFn: localRemote(bare, []), fetchFn: mirrorApi(bare).fetchFn,
    });

    assert.strictEqual(runOk('git', ['rev-parse', 'omega-deploy'], { cwd: bare }).trim(), sha, 'the snapshot branch carries it');
    assert.deepStrictEqual(treeOf(bare, 'omega-deploy'), [
      '.gitignore',
      'brands/playground/.gitignore',
      'brands/playground/omega_modules/omega.js-liba-1.0.0.tgz',
      'brands/playground/package-lock.json',
      'brands/playground/package.json',
      'brands/playground/src/app.js',
      'packages/framework.js',
    ]);
  });

  test('the pushed tree holds the tracked brandmark and no path under .omega/, a full manager mint on disk included', async () => {
    const { repo, brandRoot, bare } = buildFixture();
    jetpack.write(path.join(brandRoot, 'assets', 'logo', 'brandmark.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>\n');
    runOk('git', ['add', '-A'], { cwd: repo });
    runOk('git', ['commit', '-qm', 'brandmark'], { cwd: repo });

    // What the manager's assets service leaves in the ignored folder; none of it is a build input
    for (const relative of [
      'assets/favicon/favicon.ico',
      'assets/favicon/site.webmanifest',
      'assets/logo/brandmark/color-x.svg',
      'assets/logo/brandmark/color-512.png',
      'assets/social/brandmark/color-1024.png',
      'state.json',
    ]) {
      jetpack.write(path.join(brandRoot, '.omega', relative), 'minted\n');
    }

    await pushSnapshot({ brandRoot, owner: 'acme', repo: 'acme-omega', ref: 'omega-deploy', token: TOKEN, execFn: localRemote(bare, []), fetchFn: mirrorApi(bare).fetchFn });

    const tree = treeOf(bare, 'omega-deploy');
    assert.ok(tree.includes('assets/logo/brandmark.svg'), 'the brandmark rides as a tracked file');
    assert.deepStrictEqual(tree.filter((file) => file.startsWith('.omega/')), []);
  });

  test('a brand whose own ignore rules hide the staged tarballs and lockfile still pushes them', async () => {
    const { repo, brandRoot, bare } = buildFixture();
    jetpack.write(path.join(brandRoot, '.gitignore'), 'dist/\nomega_modules/\npackage-lock.json\n');
    const status = () => runOk('git', ['status', '--porcelain'], { cwd: repo });
    const before = status();

    const sha = await pushStaged(brandRoot, bare);

    assert.strictEqual(runOk('git', ['rev-parse', 'main'], { cwd: bare }).trim(), sha, 'the push landed');
    const tree = treeOf(bare, 'main');
    assert.ok(tree.includes('omega_modules/omega.js-liba-1.0.0.tgz'), 'the staged tarball rode');
    assert.ok(tree.includes('package-lock.json'), 'and the regenerated lockfile');
    assert.strictEqual(status(), before, 'the forced adds stayed in the temporary index');
  });

  test('a nested brand whose enclosing repo ignores *.tgz still pushes its staged tarballs', async () => {
    const { repo, brandRoot, bare } = buildFixture();
    // A file pattern the brand inherits from the repo around it, never its own
    jetpack.append(path.join(repo, '.gitignore'), '*.tgz\n');

    await pushStaged(brandRoot, bare);

    assert.ok(treeOf(bare, 'main').includes('omega_modules/omega.js-liba-1.0.0.tgz'), 'the staged tarball rode');
  });

  test('a required path that does not exist is skipped, and the push still lands', async () => {
    const { brandRoot, bare } = buildFixture();
    jetpack.write(path.join(brandRoot, '.gitignore'), 'dist/\nomega_modules/\npackage-lock.json\n');
    jetpack.remove(path.join(brandRoot, 'package-lock.json'));

    const sha = await pushStaged(brandRoot, bare);

    assert.strictEqual(runOk('git', ['rev-parse', 'main'], { cwd: bare }).trim(), sha, 'the push landed');
    const tree = treeOf(bare, 'main');
    assert.strictEqual(tree.includes('package-lock.json'), false, 'the tree simply lacks the missing path');
    assert.ok(tree.includes('omega_modules/omega.js-liba-1.0.0.tgz'), 'and the present one still rode');
  });

  test('an ignored file nobody required stays home', async () => {
    const { brandRoot, bare } = buildFixture();
    jetpack.write(path.join(brandRoot, '.gitignore'), 'dist/\nomega_modules/\nsecret.txt\n');
    jetpack.write(path.join(brandRoot, 'secret.txt'), 'never rides\n');

    await pushStaged(brandRoot, bare);

    const tree = treeOf(bare, 'main');
    assert.strictEqual(tree.includes('secret.txt'), false, 'the brand\'s own ignore rule still decides');
    assert.strictEqual(tree.includes('dist/out.js'), false, 'and so does every other one');
    assert.ok(tree.includes('omega_modules/omega.js-liba-1.0.0.tgz'), 'beside the forced staged set');
  });

  test('the resolved company layer is generated for the push and gone after it', async () => {
    const fixture = buildFixture();
    const { repo, brandRoot, bare } = fixture;

    await pushWithCompany(fixture);

    // It rode the mirror...
    assert.ok(treeOf(bare, 'main').includes('config/company-resolved.json5'), 'the runner receives what this machine resolved');

    const carried = JSON5.parse(runOk('git', ['show', 'main:config/company-resolved.json5'], { cwd: bare }));
    // `webhooks` rides too: the runner's readers need the brand's opt-out
    // statement as much as its public facts.
    // So does the parent's Firebase block: a runner has no parent repo to load it from.
    assert.deepStrictEqual(carried.company, {
      id: 'acme-co', name: 'Acme Co', url: 'https://acme.test', images: { wordmark: '/wordmark.png' },
      credit: true,
      cloud: { config: { apiKey: 'acme-co-web-key', projectId: 'acme-co-prod' } },
      webhooks: true,
    });
    assert.strictEqual(carried.config.monitoring.providers.sentry.org, 'acme-co', 'the company CONFIG layer rides too');

    // ...and the developer's tree is clean again.
    assert.strictEqual(jetpack.exists(path.join(brandRoot, 'config', 'company-resolved.json5')), false);
    assert.strictEqual(runOk('git', ['status', '--porcelain'], { cwd: repo }).includes('company-resolved'), false);
  });

  test('the resolved company layer rides even when an ignore rule hides it', async () => {
    const fixture = buildFixture();
    jetpack.append(path.join(fixture.brandRoot, '.gitignore'), 'config/company-resolved.json5\n');

    await pushWithCompany(fixture);

    assert.ok(treeOf(fixture.bare, 'main').includes('config/company-resolved.json5'), 'the runner still receives what this machine resolved');
  });

  test('a company\'s themes and brandmark ride for the runner\'s lookups, nothing else of its tree does, and they are gone after the push', async () => {
    const fixture = buildFixture();

    await pushWithCompany(fixture, {
      'themes/acme/_theme.js': 'export default {};\n',
      'assets/logo/brandmark.svg': '<svg/>\n',
      'assets/logo/wordmark.svg': '<svg/>\n',
      '.env': 'CARRIED_NOWHERE="1"\n',
    });

    const carried = treeOf(fixture.bare, 'main').filter((file) => file.startsWith('config/company-resolved/'));
    assert.deepStrictEqual(carried.sort(), [
      'config/company-resolved/assets/logo/brandmark.svg',
      'config/company-resolved/themes/acme/_theme.js',
    ]);
    assert.strictEqual(jetpack.exists(path.join(fixture.brandRoot, 'config', 'company-resolved')), false);
  });

  // Whoever reads the brand's deploy branch reads what rides, so a key beside the code must stay home
  test('of a company\'s backend code the four folders of the brand\'s own target ride, nothing that stands beside them does, and they are gone after the push', async () => {
    const fixture = buildFixture();
    jetpack.write(path.join(fixture.brandRoot, 'targets', 'backend', 'package.json'), '{ "name": "playground-backend" }\n');

    await pushWithCompany(fixture, {
      'targets/backend/src/routes/articles/post.js': 'export default async () => {};\n',
      'targets/backend/src/schemas/articles/post.js': 'export default () => ({});\n',
      'targets/backend/src/hooks/auth/on-signup.js': 'export default async () => {};\n',
      'targets/backend/src/jobs/import-articles.js': 'export default async () => {};\n',
      'targets/backend/src/index.js': 'module.exports = {};\n',
      'targets/backend/src/events/items/on-create.js': 'export default async () => {};\n',
      'targets/backend/src/.env': 'CARRIED_NOWHERE="1"\n',
      'targets/backend/.env': 'CARRIED_NOWHERE="1"\n',
      'targets/backend/service-account.json': '{ "client_email": "nobody@example.com" }\n',
      'targets/backend/firestore.rules': 'match /articles/{id} { allow read: if true; }\n',
      // The brand has no target of this name
      'targets/api/src/routes/articles/post.js': 'export default async () => {};\n',
    });

    const carried = treeOf(fixture.bare, 'main').filter((file) => file.startsWith('config/company-resolved/'));
    assert.deepStrictEqual(carried.sort(), [
      'config/company-resolved/targets/backend/src/hooks/auth/on-signup.js',
      'config/company-resolved/targets/backend/src/jobs/import-articles.js',
      'config/company-resolved/targets/backend/src/routes/articles/post.js',
      'config/company-resolved/targets/backend/src/schemas/articles/post.js',
    ]);
    assert.strictEqual(jetpack.exists(path.join(fixture.brandRoot, 'config', 'company-resolved')), false);
  });

  // The company's folders are added past every ignore rule, so git's own rule for a .env holds none of these back
  test('an env file inside a folder the company shares stays home, in its backend code and in a theme alike', async () => {
    const fixture = buildFixture();
    jetpack.write(path.join(fixture.brandRoot, 'targets', 'backend', 'package.json'), '{ "name": "playground-backend" }\n');

    await pushWithCompany(fixture, {
      'targets/backend/src/routes/articles/post.js': 'export default async () => {};\n',
      'targets/backend/src/routes/.env': 'CARRIED_NOWHERE="1"\n',
      'targets/backend/src/routes/articles/.env.production': 'CARRIED_NOWHERE="1"\n',
      'themes/acme/_theme.js': 'export default {};\n',
      'themes/acme/.env': 'CARRIED_NOWHERE="1"\n',
    });

    const carried = treeOf(fixture.bare, 'main').filter((file) => file.startsWith('config/company-resolved/'));
    assert.deepStrictEqual(carried.sort(), [
      'config/company-resolved/targets/backend/src/routes/articles/post.js',
      'config/company-resolved/themes/acme/_theme.js',
    ]);
  });

  // Such a project has no targets/ folder: its build reads what the company keeps for `backend`
  test('a backend used alone carries its company\'s code for the runner, and a website used alone carries none', async () => {
    const carried = {};
    for (const framework of ['@omega.js/backend', '@omega.js/web']) {
      const fixture = buildFixture();
      jetpack.write(path.join(fixture.brandRoot, 'package.json'), { name: 'playground', dependencies: { [framework]: '1.0.0' } });

      await pushWithCompany(fixture, {
        'targets/backend/src/routes/articles/post.js': 'export default async () => {};\n',
        'targets/backend/service-account.json': '{ "client_email": "nobody@example.com" }\n',
      });

      carried[framework] = treeOf(fixture.bare, 'main').filter((file) => file.startsWith('config/company-resolved/'));
    }

    assert.deepStrictEqual(carried, {
      '@omega.js/backend': ['config/company-resolved/targets/backend/src/routes/articles/post.js'],
      '@omega.js/web': [],
    });
  });

  // A file nobody may read stops the copy after its first folder is written
  test('a company copy that fails halfway stops the push and leaves nothing in the brand\'s config folder', { skip: process.platform === 'win32' && 'no file mode refuses a read on Windows' }, async () => {
    const fixture = buildFixture();
    const locked = path.join(fixture.base, 'parent', 'company', 'assets', 'logo', 'brandmark.svg');
    jetpack.write(locked, '<svg/>\n');
    fs.chmodSync(locked, 0o000);

    await assert.rejects(pushWithCompany(fixture, { 'themes/acme/_theme.js': 'export default {};\n' }), { code: 'EACCES' });

    assert.deepStrictEqual(jetpack.list(path.join(fixture.brandRoot, 'config')).filter((name) => name.startsWith('company-resolved')), []);
  });

  test('a brand with no company generates nothing', async () => {
    const { base, brandRoot, bare } = buildFixture();
    jetpack.write(path.join(brandRoot, 'config', 'omega.json5'), `{ brand: { id: 'playground', name: 'Playground' } }`);

    const env = ownEnv({ OMEGA_HOME: path.join(base, 'home') });
    await pushSnapshot({ brandRoot, owner: 'acme', repo: 'acme-omega', ref: 'main', token: TOKEN, execFn: localRemote(bare, []), fetchFn: mirrorApi(bare).fetchFn, env });

    assert.strictEqual(treeOf(bare, 'main').includes('config/company-resolved.json5'), false);
  });

  test('pushWorkflowFiles: every file already matches, so the default branch is NOT touched', async () => {
    const { pushWorkflowFiles } = require('../../../src/deploy-snapshot.js');
    const brandRoot = brandWithWorkflows({ 'web-build.yml': 'name: web\n', 'backend-deploy.yml': 'name: backend\n' });
    const lines = [];
    const github = githubDouble({ held: { 'web-build.yml': 'name: web\n', 'backend-deploy.yml': 'name: backend\n' } });

    const result = await pushWorkflowFiles({
      brandRoot,
      owner: 'acme',
      repo: 'acme-omega',
      branch: 'main',
      token: TOKEN,
      fetchFn: github.fetchFn,
      logger: { log: (line) => lines.push(line) },
    });

    assert.deepStrictEqual(result.pushed, [], 'nothing was written');
    assert.strictEqual(github.calls.every((call) => call.method === 'GET'), true, 'the branch was READ and nothing more');
    assert.strictEqual(lines.length, 1, 'one line says so');
    assert.match(lines[0], /already carries/);
  });

  test('pushWorkflowFiles: one missing and one changed ride ONE conventional commit', async () => {
    const { pushWorkflowFiles } = require('../../../src/deploy-snapshot.js');
    const brandRoot = brandWithWorkflows({
      'backend-deploy.yml': 'name: backend\n',
      'desktop-build.yml': 'name: desktop v2\n',
      'web-build.yml': 'name: web\n',
    });
    // backend matches, desktop differs, web is not there at all.
    const github = githubDouble({
      held: { 'backend-deploy.yml': 'name: backend\n', 'desktop-build.yml': 'name: desktop\n', 'web-build.yml': null },
    });

    const result = await pushWorkflowFiles({
      brandRoot, owner: 'acme', repo: 'acme-omega', branch: 'main', token: TOKEN, fetchFn: github.fetchFn,
    });

    assert.deepStrictEqual(result.pushed, ['desktop-build.yml', 'web-build.yml'], 'exactly the two that differ');
    assert.deepStrictEqual(github.written.blobs, ['name: desktop v2\n', 'name: web\n'], 'and only their bytes became blobs');
    assert.deepStrictEqual(github.written.tree.tree.map((entry) => entry.path), [
      '.github/workflows/desktop-build.yml',
      '.github/workflows/web-build.yml',
    ]);
    assert.strictEqual(github.written.tree.base_tree, 'tree-of-head', 'on top of the branch\'s own tree: nothing else changes');
    assert.strictEqual(github.written.commit.message, 'chore(ci): compose desktop-build.yml, web-build.yml');
    assert.deepStrictEqual(github.written.commit.parents, ['head0000000000'], 'a commit on the branch\'s head, never a rewrite of it');
    assert.deepStrictEqual(github.written.ref, {
      method: 'PATCH',
      route: '/git/refs/heads/main',
      body: { sha: 'commit-new-0000' },
    });
  });

  test('pushWorkflowFiles: an EMPTY repo gets a parentless commit and a created ref', async () => {
    const { pushWorkflowFiles } = require('../../../src/deploy-snapshot.js');
    const brandRoot = brandWithWorkflows({ 'web-build.yml': 'name: web\n' });
    const github = githubDouble({ held: {}, head: null });

    const result = await pushWorkflowFiles({
      brandRoot, owner: 'acme', repo: 'acme-omega', branch: 'main', token: TOKEN, fetchFn: github.fetchFn,
    });

    assert.deepStrictEqual(result.pushed, ['web-build.yml']);
    assert.strictEqual(github.written.tree.base_tree, undefined, 'there is no tree to build on');
    assert.deepStrictEqual(github.written.commit.parents, [], 'and no head to parent it to');
    assert.deepStrictEqual(github.written.ref, {
      method: 'POST',
      route: '/git/refs',
      body: { ref: 'refs/heads/main', sha: 'commit-new-0000' },
    });
  });

  test('pushWorkflowFiles: a RETIRED composed file leaves in the same commit, a hand-written one stays', async () => {
    const { pushWorkflowFiles } = require('../../../src/deploy-snapshot.js');
    const webHeader = '# GENERATED by the targets/web framework scaffold. Do not edit.\n';
    const websiteHeader = '# GENERATED by the targets/website framework scaffold. Do not edit.\n';
    const brandRoot = brandWithWorkflows({ 'web-build.yml': `${webHeader}name: web v2\n` });
    // The rename left website-build.yml behind; release.yml is the brand's own.
    const github = githubDouble({
      held: {
        'release.yml': 'name: release\n',
        'web-build.yml': `${webHeader}name: web\n`,
        'website-build.yml': `${websiteHeader}name: website\n`,
      },
    });

    const result = await pushWorkflowFiles({
      brandRoot, owner: 'acme', repo: 'acme-omega', branch: 'main', token: TOKEN, fetchFn: github.fetchFn,
    });

    assert.deepStrictEqual(result.pushed, ['web-build.yml']);
    assert.deepStrictEqual(result.removed, ['website-build.yml'], 'the retired composed file, and only it');
    assert.deepStrictEqual(github.written.tree.tree, [
      { path: '.github/workflows/web-build.yml', mode: '100644', type: 'blob', sha: 'blob-1' },
      { path: '.github/workflows/website-build.yml', mode: '100644', type: 'blob', sha: null },
    ], 'a null sha deletes the file; release.yml is never in the tree');
    assert.strictEqual(github.written.tree.base_tree, 'tree-of-head');
    assert.strictEqual(github.written.commit.message, 'chore(ci): compose web-build.yml, retire website-build.yml');
    assert.deepStrictEqual(github.written.ref, {
      method: 'PATCH',
      route: '/git/refs/heads/main',
      body: { sha: 'commit-new-0000' },
    });
  });
});
