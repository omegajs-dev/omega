/**
 * Deploy executor: the ONE workflow_dispatch path shared by CLI
 * deploys and server-side content-publish. Pins: remote-url parsing, token
 * layering, the dispatch plan shape (dry-run = the plan, nothing sent),
 * success/failure against an injected fetch, and the no-token error.
 * The snapshotBrand cases pack a linked brand with real npm and push it with
 * real git, to a bare repo that git is told to use for the one on GitHub.
 */
const { describe, test, mkTmp, withOrigin, applyEnv, ownEnv, runOk, start, happensWithin, SPAWN_TIMEOUT } = require('@omega.js/devkit/test');
const { npmEnv, writeLock } = require('@omega.js/devkit/test/loopback-registry');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const jetpack = require('fs-jetpack');

const {
  parseRemoteUrl,
  dispatchRepo,
  resolveRepo,
  resolveToken,
  buildDispatch,
  dispatchWorkflow,
  deployViaDispatch,
  resolveDeployLane,
  snapshotBrand,
} = require('../../../src/deploy.js');
const { TOKEN, bareMirror, mirrorApi, revOf, treeOf } = require('../../lib/_mirror.js');
const { askedStop } = require('../../lib/_asked-stop.js');

// git has a home and a config of this file's own, so it reads nobody's name, signing key, hooks folder or credentials
const HOME = mkTmp('omega-executor-home-');
const GITCONFIG = path.join(HOME, 'gitconfig');
jetpack.write(GITCONFIG, '[user]\n\tname = Fixture\n\temail = fixture@example.com\n');
applyEnv({ HOME, XDG_CONFIG_HOME: undefined, GIT_CONFIG_GLOBAL: GITCONFIG, GIT_CONFIG_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: 'file' });

// ---- resolveDeployLane + the snapshot lane

/** A brand tree: a root with `targets/site`, linked or registry-clean. */
function stageBrandTree({ linked }) {
  const fs = require('node:fs');
  const path = require('node:path');

  const scratch = mkTmp('omega-deploy-lane-');
  const targetDir = path.join(scratch, 'brand', 'targets', 'site');
  fs.mkdirSync(targetDir, { recursive: true });
  fs.mkdirSync(path.join(scratch, 'brand', 'config'), { recursive: true });
  fs.writeFileSync(path.join(scratch, 'brand', 'config', 'omega.json5'), '{ brand: { id: \'acme\' } }');
  fs.writeFileSync(path.join(scratch, 'brand', 'package.json'), JSON.stringify({ name: 'brand', private: true, workspaces: ['targets/*'] }));
  fs.writeFileSync(path.join(targetDir, 'package.json'), JSON.stringify({
    name: 'site',
    dependencies: { '@omega.js/web': linked ? 'file:../../../packages/web' : '^0.1.0' },
  }));

  return { scratch, brandRoot: path.join(scratch, 'brand'), targetDir };
}

/**
 * The steps every delivery now starts with, recorded
 * rather than run: the origin gate every lane passes, the registry lane's
 * lockfile gate, the default-branch read,
 * the gh-pages heal of the name that read returned, and the composed
 * workflows' compare and push to that branch. The behind check is git's, so it
 * is recorded here too and a case that wants a refusal overrides it.
 *
 * @param {string[]} order - The run's step log.
 * @returns {object} The steps to inject.
 */
function laneSteps(order) {
  return {
    origin: (options) => order.push(`origin:${options.root}`),
    lockfile: (options) => order.push(`lockfile:${options.root}`),
    defaultBranch: async () => { order.push('defaultBranch'); return 'main'; },
    heal: async (options) => { order.push('heal'); return options.current; },
    behind: (options) => order.push(`behind:${options.branch}`),
    workflows: async (options) => { order.push(`workflows:${options.branch}`); return { pushed: [], sha: null }; },
  };
}

// ---- snapshotBrand over a real linked brand

// What a check is sent of linkedWorld's brand: the files a runner lacks, and no other
const PACKED = ['omega_modules/omega.js-web-1.0.0.tgz', 'package-lock.json', 'package.json', 'targets/site/package.json'];

// The options of a check's snapshot and of a deploy's, beside the ones every snapshot takes
const CHECK = { ref: 'omega-checks', message: 'chore(checks): snapshot', packedOnly: true };
const DEPLOY = { ref: 'omega-deploy', message: 'chore(deploy): snapshot' };

/**
 * A brand linked to a checkout beside it and committed whole to a repo of its own, its lockfile, a file of
 * its site and an .env included; the bare repo standing for the one on GitHub, whose deploy branch holds a
 * commit already; and the env of a machine whose npm has no registry to reach.
 * @param {{ company?: boolean }} [options] - Whether the brand is of a company on that machine, which shares a theme
 * @returns {{ brandRoot: string, repo: string, bare: string, env: object }}
 */
function linkedWorld({ company = false } = {}) {
  const base = mkTmp('omega-checks-');
  const brandRoot = path.join(base, 'brand');
  const web = { name: '@omega.js/web', version: '1.0.0', main: 'index.js' };
  const files = {
    'packages/web/package.json': web,
    'packages/web/index.js': 'module.exports = 1;\n',
    'brand/config/omega.json5': `{ brand: { id: 'acme', name: 'Acme' }, ${company ? 'company: { id: \'acme-co\' }, ' : ''}targets: { site: { type: 'web' } } }\n`,
    'brand/package.json': { name: 'acme', version: '0.0.1', private: true, workspaces: ['targets/*'], devDependencies: { '@omega.js/web': 'file:../packages/web' } },
    'brand/targets/site/package.json': { name: 'acme-site', version: '0.0.1', private: true, dependencies: { '@omega.js/web': 'file:../../../packages/web' } },
    'brand/targets/site/src/page.md': 'committed\n',
    'brand/.env': 'FIXTURE_KEY="tracked"\n',
    ...(company && {
      'parent/config/omega.json5': '{ brand: { id: \'acme-co\', name: \'Acme Co\', url: \'https://acme.test\' }, company: { id: \'self\' } }\n',
      'parent/company/config/omega.json5': '{}\n',
      'parent/company/themes/acme/_theme.js': 'export default {};\n',
      'parent/company/.env': 'FIXTURE_COMPANY_KEY="stays"\n',
      'home/brands.json': { 'acme-co': { root: path.join(base, 'parent'), name: 'Acme Co', url: 'https://acme.test' } },
    }),
  };
  for (const [file, contents] of Object.entries(files)) jetpack.write(path.join(base, file), contents);
  writeLock(brandRoot, null, { '../packages/web': web, 'node_modules/@omega.js/web': { resolved: '../packages/web', link: true } });
  for (const args of [['init', '-q', '-b', 'main'], ['add', '-A'], ['commit', '-qm', 'the brand']]) runOk('git', args, { cwd: brandRoot });

  const repo = `${path.basename(base)}-omega`;
  const bare = bareMirror(base);
  jetpack.append(GITCONFIG, `[url "${pathToFileURL(bare).href}"]\n\tinsteadOf = https://github.com/acme/${repo}.git\n`);
  runOk('git', ['fetch', '-q', brandRoot, 'refs/heads/main:refs/heads/omega-deploy'], { cwd: bare });
  return { brandRoot, repo, bare, env: { ...npmEnv(), OMEGA_HOME: path.join(base, 'home') } };
}

/** Send a world's brand through the real pack and the real push, <options> being the ones a deploy and a check differ by. */
function send({ brandRoot, repo, bare, env }, options) {
  return snapshotBrand({
    lane: resolveDeployLane({ dir: brandRoot }), owner: 'acme', repo, token: TOKEN, logger: { log: () => {} }, fetchFn: mirrorApi(bare).fetchFn, env, ...options,
  });
}

/** Each path a ref's tree carries, to git's id of its bytes. */
function blobsOf(bare, ref) {
  const lines = runOk('git', ['ls-tree', '-r', ref], { cwd: bare }).trim().split('\n');
  return Object.fromEntries(lines.map((line) => {
    const [, sha, file] = /^\S+ blob (\S+)\t(.+)$/.exec(line);
    return [file, sha];
  }));
}

// One run on the brand it stands in, in a process of its own: a deploy or a check, by its NAME. Its pack respells
// a manifest as the real one does, and its push waits for the file GO where the case names one.
const RUN = `const fs = require('node:fs');
const { setTimeout: delay } = require('node:timers/promises');
const { snapshotBrand, resolveDeployLane } = require(${JSON.stringify(require.resolve('../../../src/deploy.js'))});
const { NAME, ORDER, GO } = process.env;
const note = (what) => fs.appendFileSync(ORDER, NAME + ' ' + what + '\\n');
const stage = async () => {
  note('packs');
  const before = fs.readFileSync('package.json', 'utf8');
  fs.writeFileSync('package.json', before.replace('file:../packages/web', 'file:omega_modules/web.tgz'));
  return { staged: ['@omega.js/web'], restore: async () => { fs.writeFileSync('package.json', before); note('put the files back'); } };
};
const push = async () => {
  while (GO && !fs.existsSync(GO)) await delay(20);
  return 'a'.repeat(40);
};
note('starts');
snapshotBrand({
  lane: resolveDeployLane({ dir: process.cwd() }), owner: 'acme', repo: 'acme-omega', ref: 'omega-' + NAME, token: 'tok', message: NAME,
  packedOnly: NAME === 'checks', logger: { log: () => {} }, env: process.env, steps: { stage, push },
}).catch((error) => { console.error(error); process.exitCode = 1; });`;

// One deploy of the brand it stands in, in a process of its own, with the real pack. Where the case names the file
// STAGED, its push notes there that the files are staged, then ends the process (EXITS) or waits for good.
const HELD = `const fs = require('node:fs');
const { snapshotBrand, resolveDeployLane } = require(${JSON.stringify(require.resolve('../../../src/deploy.js'))});
const push = () => new Promise(() => {
  fs.writeFileSync(process.env.STAGED, '');
  if (process.env.EXITS) process.exit(3);
  setInterval(() => {}, 1000);
});
snapshotBrand({
  lane: resolveDeployLane({ dir: process.cwd() }), owner: 'acme', repo: 'acme-omega', ref: 'omega-deploy', token: 'tok', message: 'held',
  env: process.env, steps: process.env.STAGED ? { push } : {},
}).catch((error) => { console.error(error.message); process.exitCode = error.exitCode || 1; });`;

/** What git sees changed, new or gone in a brand that was committed whole. */
const uncommitted = (brandRoot) => runOk('git', ['status', '--porcelain'], { cwd: brandRoot }).trim();

// What a brand can hold uncommitted that a check would pass on: the file, and how the case leaves it
const UNCOMMITTED = {
  'the root manifest, changed': ['package.json', (file) => jetpack.append(file, '\n')],
  'a target\'s manifest, changed and staged': ['targets/site/package.json', (file, git) => {
    jetpack.append(file, '\n');
    git('add', '-A');
  }],
  'the manifest of a new target': ['targets/app/package.json', (file) => jetpack.write(file, { name: 'acme-app', version: '0.0.1', private: true })],
  'the lockfile, changed': ['package-lock.json', (file) => jetpack.append(file, '\n')],
  'the lockfile, in no commit': ['package-lock.json', (file, git) => {
    git('rm', '-q', '--cached', 'package-lock.json');
    git('commit', '-qm', 'no lockfile');
  }],
};

describe('deploy', () => {
  test('parseRemoteUrl: ssh, https, and .git-less forms', () => {
    assert.deepStrictEqual(parseRemoteUrl('git@github.com:omegajs-dev/omega.git'), { owner: 'omegajs-dev', repo: 'omega' });
    assert.deepStrictEqual(parseRemoteUrl('https://github.com/acme/site.git'), { owner: 'acme', repo: 'site' });
    assert.deepStrictEqual(parseRemoteUrl('https://github.com/acme/site'), { owner: 'acme', repo: 'site' });
    assert.strictEqual(parseRemoteUrl('https://gitlab.com/acme/site.git'), null, 'non-GitHub remotes are not silently accepted');
    assert.strictEqual(parseRemoteUrl(''), null);
  });

  test('resolveRepo: reads the origin remote via the injected exec', () => {
    const calls = [];
    const repo = resolveRepo({
      cwd: '/tmp/x',
      execFn: (cmd, opts) => {
        calls.push({ cmd, cwd: opts.cwd });
        return 'git@github.com:acme/site.git\n';
      },
    });
    assert.deepStrictEqual(repo, { owner: 'acme', repo: 'site' });
    assert.strictEqual(calls[0].cmd, 'git config --get remote.origin.url');
    assert.strictEqual(calls[0].cwd, '/tmp/x');

    assert.throws(() => resolveRepo({ execFn: () => 'https://example.com/not-github.git' }), { message: /Cannot parse a GitHub repo/ });
  });

  test('dispatchRepo: the CONFIG names the SOURCE repo a dispatch addresses, never a remote', () => {
    assert.deepStrictEqual(dispatchRepo({ brand: { id: 'acme' }, repo: { owner: 'Acme-Org' } }), { owner: 'Acme-Org', repo: 'acme-omega' });

    // The workflows live on the SOURCE repo whatever a target publishes to, so a
    // web target's own website repo never becomes the dispatch address.
    assert.deepStrictEqual(dispatchRepo({ brand: { id: 'acme' }, repo: { owner: 'Acme-Org' }, targets: { web: { type: 'web' } } }), { owner: 'Acme-Org', repo: 'acme-omega' });

    // Half an address addresses nothing: throw instead of POSTing to `undefined/acme`.
    assert.throws(() => dispatchRepo({ brand: { id: 'acme' } }), { message: /brand repo to dispatch on/ });
    assert.throws(() => dispatchRepo({}), { message: /brand repo to dispatch on/ });

    // The lead says what failed; the shared line says how to fix it.
    assert.throws(() => dispatchRepo({ brand: { id: 'acme' } }), (error) => error.message.includes('Set repo.owner and brand.id in config/omega.json5: the source repo is <brand.id>-omega under that owner.'));
  });

  test('dispatchTarget: the repo from config, and the COMPOSED workflow name inside a brand', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const { dispatchTarget } = require('../../../src/deploy.js');

    const config = { brand: { id: 'acme' }, repo: { owner: 'Acme-Org' } };
    const brandRoot = mkTmp('omega-dispatch-target-');
    const targetDir = path.join(brandRoot, 'targets', 'extension');

    fs.mkdirSync(path.join(brandRoot, 'config'), { recursive: true });
    fs.mkdirSync(targetDir, { recursive: true });
    fs.writeFileSync(path.join(brandRoot, 'config', 'omega.json5'), '{ brand: { id: \'acme\' }, targets: { extension: { type: \'extension\' } } }');

    // A target inside a brand: its CI lives at the BRAND ROOT under the
    // per-target name the scaffold composed.
    assert.deepStrictEqual(dispatchTarget({ projectRoot: targetDir, config, workflow: 'publish.yml' }), { owner: 'Acme-Org', repo: 'acme-omega', workflow: 'extension-publish.yml' });

    // Standalone: the framework's own file name, unchanged.
    const standalone = mkTmp('omega-dispatch-standalone-');
    assert.deepStrictEqual(dispatchTarget({ projectRoot: standalone, config, workflow: 'build.yml' }), { owner: 'Acme-Org', repo: 'acme-omega', workflow: 'build.yml' });

    // Half an address addresses nothing: the repo rule is dispatchRepo's.
    assert.throws(() => dispatchTarget({ projectRoot: standalone, config: { brand: { id: 'acme' } }, workflow: 'build.yml' }), { message: /brand repo to dispatch on/ });
  });

  test('resolveToken: GH_TOKEN → GITHUB_TOKEN → gh auth token → null', () => {
    assert.strictEqual(resolveToken({ env: { GH_TOKEN: 'a', GITHUB_TOKEN: 'b' }, execFn: () => { throw new Error('no'); } }), 'a');
    assert.strictEqual(resolveToken({ env: { GITHUB_TOKEN: 'b' }, execFn: () => { throw new Error('no'); } }), 'b');
    assert.strictEqual(resolveToken({ env: {}, execFn: () => 'gh-tok\n' }), 'gh-tok');
    assert.strictEqual(resolveToken({ env: {}, execFn: () => { throw new Error('gh not installed'); } }), null);
  });

  test('buildDispatch: plan shape + inputs only when present', () => {
    const plan = buildDispatch({ owner: 'acme', repo: 'site', workflow: 'build.yml' });
    assert.strictEqual(plan.method, 'POST');
    assert.strictEqual(plan.url, 'https://api.github.com/repos/acme/site/actions/workflows/build.yml/dispatches');
    assert.deepStrictEqual(plan.body, { ref: 'main' }, 'no inputs key when none given');
    assert.strictEqual(plan.runsUrl, 'https://github.com/acme/site/actions/workflows/build.yml');

    const withInputs = buildDispatch({ owner: 'a', repo: 'r', workflow: 'w.yml', ref: 'develop', inputs: { platforms: 'all' } });
    assert.deepStrictEqual(withInputs.body, { ref: 'develop', inputs: { platforms: 'all' } });

    assert.throws(() => buildDispatch({ owner: 'a', repo: 'r' }), { message: /missing workflow/ });
  });

  test('dispatchWorkflow: 204 succeeds, non-204 throws with body, no token throws guidance', async () => {
    const plan = buildDispatch({ owner: 'a', repo: 'r', workflow: 'w.yml' });

    const sent = [];
    const ok = await dispatchWorkflow(plan, {
      token: 'tok',
      fetchFn: async (url, init) => {
        sent.push({ url, init });
        return { status: 204 };
      },
    });
    assert.strictEqual(ok, plan);
    assert.strictEqual(sent[0].url, plan.url);
    assert.strictEqual(sent[0].init.headers.Authorization, 'Bearer tok');
    assert.deepStrictEqual(JSON.parse(sent[0].init.body), { ref: 'main' });

    await assert.rejects(dispatchWorkflow(plan, { token: 'tok', fetchFn: async () => ({ status: 404, text: async () => 'Not Found' }) }), { message: /workflow_dispatch failed \(404\): Not Found/ });

    await assert.rejects(dispatchWorkflow(plan, { token: null }), { message: /No GitHub token/ });
  });

  test('deployViaDispatch: dry-run builds the plan and sends NOTHING', async () => {
    let fetched = 0;
    const result = await deployViaDispatch({
      workflow: 'build.yml',
      dryRun: true,
      execFn: () => 'git@github.com:acme/site.git',
      fetchFn: async () => { fetched++; return { status: 204 }; },
    });
    assert.strictEqual(result.dispatched, false);
    assert.strictEqual(fetched, 0, 'dry-run must not touch the network');
    assert.strictEqual(result.plan.url, 'https://api.github.com/repos/acme/site/actions/workflows/build.yml/dispatches');
  });

  test('deployViaDispatch: explicit owner/repo skips git; live path dispatches', async () => {
    const sent = [];
    const result = await deployViaDispatch({
      workflow: 'publish.yml',
      owner: 'acme',
      repo: 'site',
      env: { GH_TOKEN: 'tok' },
      fetchFn: async (url) => { sent.push(url); return { status: 204 }; },
      execFn: () => { throw new Error('git must not be called when owner/repo are explicit'); },
    });
    assert.strictEqual(result.dispatched, true);
    assert.strictEqual(sent.length, 1);
  });

  // ---- findLocalSpecs (what makes a tree LINKED, and so a snapshot lane)
  test('findLocalSpecs lists tree-wide file: @omega.js specs', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const { findLocalSpecs } = require('../../../src/deploy.js');

    const scratch = mkTmp('omega-deploy-guard-');
    const targetDir = path.join(scratch, 'targets', 'site');
    fs.mkdirSync(targetDir, { recursive: true });
    fs.writeFileSync(path.join(scratch, 'package.json'), JSON.stringify({ name: 'brand', private: true, workspaces: ['targets/*'] }));
    fs.writeFileSync(path.join(targetDir, 'package.json'), JSON.stringify({
      name: 'site',
      dependencies: { '@omega.js/web': 'file:../../monorepo/packages/web', '@omega.js/client': '^0.1.0' },
    }));

    const offenders = findLocalSpecs({ dir: targetDir });
    assert.strictEqual(offenders.length, 1, 'exactly the file: spec is an offender');
    assert.match(offenders[0], /@omega\.js\/web: file:/);

    // Registry-clean tree: an empty list, which is the push lane
    fs.writeFileSync(path.join(targetDir, 'package.json'), JSON.stringify({
      name: 'site',
      dependencies: { '@omega.js/web': '^0.1.0', '@omega.js/client': '^0.1.0' },
    }));
    assert.deepStrictEqual(findLocalSpecs({ dir: targetDir }), []);
  });

  test('resolveDeployLane: ONE lane for every brand with a repo, on omega-deploy', () => {
    const path = require('node:path');
    const { resolveDeployLane } = require('../../../src/deploy.js');

    // Nested: the brand root is not the toplevel of the repo it sits in. Its
    // mirror repo takes the snapshot on the deploy branch like any other brand,
    // and that repo's own default branch holds the composed workflows.
    const nested = stageBrandTree({ linked: false });
    const nestedLane = resolveDeployLane({ dir: nested.targetDir, execFn: () => `${nested.scratch}\n` });
    assert.deepStrictEqual({ mode: nestedLane.mode, ref: nestedLane.ref, nested: nestedLane.nested, linked: nestedLane.linked, brandRoot: nestedLane.brandRoot }, { mode: 'snapshot', ref: 'omega-deploy', nested: true, linked: false, brandRoot: nested.brandRoot });

    // Linked, its own repo: the packed tarballs never enter the real history
    const linked = stageBrandTree({ linked: true });
    const linkedLane = resolveDeployLane({ dir: linked.targetDir, execFn: (cmd) => (cmd.includes('--show-toplevel') ? `${linked.brandRoot}\n` : 'feature\n') });
    assert.deepStrictEqual({ mode: linkedLane.mode, ref: linkedLane.ref, nested: linkedLane.nested, linked: linkedLane.linked }, { mode: 'snapshot', ref: 'omega-deploy', nested: false, linked: true });

    // Registry-clean and its own repo: the SAME lane. The push lane, which
    // committed the developer's branch and dispatched it, is gone: CI only ever
    // builds omega-deploy, whoever started the deploy.
    const plain = stageBrandTree({ linked: false });
    const plainLane = resolveDeployLane({
      dir: plain.brandRoot,
      execFn: (cmd) => (cmd.includes('--show-toplevel') ? `${plain.brandRoot}\n` : 'release/2\n'),
    });
    assert.deepStrictEqual({ mode: plainLane.mode, ref: plainLane.ref, nested: plainLane.nested, linked: plainLane.linked }, { mode: 'snapshot', ref: 'omega-deploy', nested: false, linked: false });

    // A brand outside git at all cannot snapshot: the dispatch alone, on whatever
    // the deploy branch already holds
    const loose = stageBrandTree({ linked: false });
    const looseLane = resolveDeployLane({
      dir: loose.brandRoot,
      execFn: () => { throw new Error('not a git repository'); },
    });
    assert.deepStrictEqual({ mode: looseLane.mode, ref: looseLane.ref, nested: looseLane.nested, repo: looseLane.repo }, { mode: 'dispatch', ref: 'omega-deploy', nested: false, repo: false });
  });

  test('deployViaDispatch: the snapshot lane checks, composes, packs, pushes, restores, waits, THEN dispatches', async () => {
    const order = [];
    const nested = stageBrandTree({ linked: true });
    let waitedFor = null;

    const result = await deployViaDispatch({
      workflow: 'desktop-build.yml',
      owner: 'omegajs-dev',
      repo: 'playground-omega',
      dir: nested.targetDir,
      token: 'tok',
      execFn: () => `${nested.scratch}\n`,
      fetchFn: async () => { order.push('dispatch'); return { status: 204 }; },
      steps: {
        ...laneSteps(order),
        stage: async ({ dir }) => {
          order.push(`stage:${dir}`);
          return { staged: ['@omega.js/web'], restore: async () => order.push('restore') };
        },
        push: (options) => {
          // The push is told what the stage produced, so it can refuse a tree
          // whose ignore rules would drop it.
          assert.deepStrictEqual(options.require, ['omega_modules', 'package-lock.json']);
          order.push(`push:${options.ref}`);
          return 'abc123';
        },
        // The ref has to RESOLVE to what the push just wrote before anything
        // dispatches against it.
        waitRef: async (options) => {
          waitedFor = options;
          order.push(`waitRef:${options.ref}`);
        },
        wait: async (options) => { order.push(`wait:${options.workflow}`); },
      },
    });

    assert.deepStrictEqual(order, [
      // The origin gate runs on every lane; a nested brand has no origin
      // of its own, which the real gate answers as nothing to compare.
      `origin:${nested.brandRoot}`,
      'defaultBranch',
      'heal',
      // A nested brand's git toplevel is the enclosing repo's, so there is no
      // checkout of the brand's own repo to be behind.
      'workflows:main',
      `stage:${nested.brandRoot}`,
      'push:omega-deploy',
      'restore',
      'waitRef:omega-deploy',
      'wait:desktop-build.yml',
      'dispatch',
    ]);
    assert.strictEqual(waitedFor.sha, 'abc123', 'it waits for the sha the push returned');
    assert.strictEqual(result.dispatched, true);
    assert.strictEqual(result.lane.mode, 'snapshot');
    assert.strictEqual(result.sha, 'abc123', 'the verb prints and follows the sha this deploy pushed');
    assert.strictEqual(result.plan.body.ref, 'omega-deploy', 'the dispatch runs the ref the snapshot landed on');
  });

  test('deployViaDispatch: a failed snapshot restores the tree and never dispatches', async () => {
    const order = [];
    const nested = stageBrandTree({ linked: true });

    await assert.rejects(deployViaDispatch({
        workflow: 'desktop-build.yml',
        owner: 'acme',
        repo: 'acme-omega',
        dir: nested.targetDir,
        token: 'tok',
        execFn: () => `${nested.scratch}\n`,
        fetchFn: async () => { order.push('dispatch'); return { status: 204 }; },
        steps: {
          ...laneSteps(order),
          stage: async () => ({ staged: [], restore: async () => order.push('restore') }),
          push: async () => { throw new Error('remote rejected the snapshot'); },
          wait: async () => order.push('wait'),
        },
      }), { message: /remote rejected the snapshot/ });

    assert.deepStrictEqual(order, [`origin:${nested.brandRoot}`, 'defaultBranch', 'heal', 'workflows:main', 'restore'], 'the tree goes back, and nothing else runs');
  });

  test('deployViaDispatch: a PLAIN brand takes the same one lane, and a brand outside git only dispatches', async () => {
    const plain = stageBrandTree({ linked: false });
    const order = [];
    const steps = {
      ...laneSteps(order),
      // Registry-clean: nothing to pack, so the stage never runs on this tree.
      stage: async () => { order.push('stage'); return { staged: [], restore: async () => order.push('restore') }; },
      push: (options) => { order.push(`push:${options.ref}`); return 'abc1234567890'; },
      waitRef: () => order.push('waitRef'),
      wait: () => order.push('wait'),
    };
    const base = {
      workflow: 'website-build.yml',
      owner: 'acme',
      repo: 'acme-omega',
      dir: plain.brandRoot,
      token: 'tok',
      execFn: (cmd) => (cmd.includes('--show-toplevel') ? `${plain.brandRoot}\n` : 'main\n'),
      fetchFn: async () => { order.push('dispatch'); return { status: 204 }; },
      steps,
    };

    // The push lane is gone: a registry-clean brand that owns its repo
    // snapshots to omega-deploy like every other brand, and its own branch is
    // never committed for it.
    const result = await deployViaDispatch({ ...base });
    assert.deepStrictEqual(order, [
      // The origin gate, on every lane
      `origin:${plain.brandRoot}`,
      // Registry-clean: the brand's own lock ships, so the gate runs next
      `lockfile:${plain.brandRoot}`,
      'defaultBranch',
      'heal',
      'behind:main',
      'workflows:main',
      'push:omega-deploy',
      'waitRef',
      'wait',
      'dispatch',
    ]);
    assert.strictEqual(result.sha, 'abc1234567890', 'every lane pushes a snapshot the follower can hold the run to');
    assert.strictEqual(result.lane.mode, 'snapshot');

    // A brand outside git altogether: nothing to snapshot FROM, so the dispatch
    // is the whole lane, never a raw `fatal: not a git repository`.
    order.length = 0;
    const loose = await deployViaDispatch({ ...base, execFn: () => { throw new Error('not a git repository'); } });
    assert.deepStrictEqual(order, [`origin:${plain.brandRoot}`, 'wait', 'dispatch'], 'no repo: no delivery at all, and no git error; the origin gate still runs, because the dispatch still acts on the derived repo');
    assert.strictEqual(loose.lane.mode, 'dispatch');
    assert.strictEqual(loose.plan.body.ref, 'omega-deploy', 'and it dispatches the one branch CI builds');
  });

  test('deliverLane: a checkout BEHIND the default branch refuses, naming the fix', async () => {
    const { deliverLane, assertNotBehind } = require('../../../src/deploy.js');
    const lane = { mode: 'snapshot', ref: 'omega-deploy', nested: false, linked: false, repo: true, brandRoot: '/brand' };
    const order = [];

    await assert.rejects((() => deliverLane({
        lane,
        owner: 'acme',
        repo: 'acme-omega',
        token: 'tok',
        steps: {
          lockfile: () => {},
          defaultBranch: async () => 'main',
          behind: (options) => assertNotBehind({
            ...options,
            // Real git's answer, injected: `merge-base --is-ancestor` exits
            // nonzero exactly when the remote branch is not in this history.
            execFn: (file, args) => {
              if (args[0] === 'merge-base') throw Object.assign(new Error('exit 1'), { status: 1 });
              return '';
            },
          }),
          workflows: async () => order.push('workflows'),
          push: () => order.push('push'),
        },
      }))(), (error) => {
        assert.match(error.message, /behind origin\/main/);
        assert.match(error.message, /pushes it as its snapshot over omega-deploy/, 'it says what would be lost');
        assert.match(error.message, /git pull/, 'and the fix');
        return true;
      });

    assert.deepStrictEqual(order, [], 'the refusal is before the workflow push and before the snapshot');
  });

  test('assertNotBehind: a fetch that fails for any reason but a missing remote or ref REFUSES', async () => {
    const { assertNotBehind } = require('../../../src/deploy.js');
    const fetchFailing = (said) => (file, args) => {
      if (args[0] === 'fetch') throw Object.assign(new Error(`Command failed: git fetch origin main\n${said}`), { status: 128 });
      return '';
    };

    // A token that cannot read the repo would otherwise deploy as "nothing to be
    // behind", pushing a stale checkout as the snapshot over everything the branch carries.
    await assert.rejects(assertNotBehind({ cwd: '/brand', branch: 'main', execFn: fetchFailing('fatal: Authentication failed for \'https://github.com/acme/acme-omega.git/\'\n') }), (error) => {
        assert.match(error.message, /Authentication failed/, 'git\'s own words ride the refusal');
        assert.match(error.message, /origin\/main/);
        return true;
      });

    // The two answers that really are nothing to be behind.
    const lines = [];
    await assertNotBehind({
      cwd: '/brand',
      branch: 'main',
      logger: { log: (line) => lines.push(line) },
      execFn: fetchFailing('fatal: couldn\'t find remote ref main\n'),
    });
    await assertNotBehind({
      cwd: '/brand',
      branch: 'main',
      logger: { log: (line) => lines.push(line) },
      execFn: fetchFailing('fatal: \'origin\' does not appear to be a git repository\n'),
    });

    assert.strictEqual(lines.length, 2, 'both proceed, each saying so once');
    assert.match(lines[0], /nothing to be behind/);
  });

  test('deliverLane: a NESTED brand skips the behind check: its git toplevel is someone else\'s repo', async () => {
    const { deliverLane } = require('../../../src/deploy.js');
    const order = [];
    const lane = { mode: 'snapshot', ref: 'omega-deploy', nested: true, linked: false, repo: true, brandRoot: '/brand' };

    await deliverLane({
      lane,
      owner: 'omegajs-dev',
      repo: 'playground-omega',
      token: 'tok',
      steps: {
        ...laneSteps(order),
        behind: () => order.push('behind'),
        push: () => 'abc1234567890',
        waitRef: async () => order.push('waitRef'),
      },
    });

    assert.deepStrictEqual(order, ['origin:/brand', 'lockfile:/brand', 'defaultBranch', 'heal', 'workflows:main', 'waitRef'], 'no behind check ran');
  });

  test('deliverLane: a gh-pages default is HEALED before anything is written to it', async () => {
    const { deliverLane } = require('../../../src/deploy.js');
    const order = [];
    const composed = [];
    const lane = { mode: 'snapshot', ref: 'omega-deploy', nested: true, linked: false, repo: true, brandRoot: '/brand' };

    await deliverLane({
      lane,
      owner: 'acme',
      repo: 'acme-omega',
      token: 'tok',
      steps: {
        lockfile: () => {},
        defaultBranch: async () => { order.push('defaultBranch'); return 'gh-pages'; },
        // The heal takes the name the read returned and answers with the branch
        // the rest of the lane uses: published output is never composed onto.
        heal: async (options) => { order.push(`heal:${options.current}`); return 'main'; },
        workflows: async (options) => {
          composed.push(options.branch);
          order.push(`workflows:${options.branch}`);
          return { pushed: [], sha: null };
        },
        push: () => 'abc1234567890',
        waitRef: async () => order.push('waitRef'),
      },
    });

    assert.deepStrictEqual(order, ['defaultBranch', 'heal:gh-pages', 'workflows:main', 'waitRef']);
    assert.deepStrictEqual(composed, ['main'], 'the compose commit goes to the healed branch, never to gh-pages');
  });

  test('deployViaDispatch: a dry run reports the lane and touches neither git nor the network', async () => {
    const nested = stageBrandTree({ linked: true });
    const order = [];
    const lines = [];

    const result = await deployViaDispatch({
      workflow: 'desktop-build.yml',
      owner: 'acme',
      repo: 'acme-omega',
      dir: nested.targetDir,
      dryRun: true,
      execFn: () => `${nested.scratch}\n`,
      fetchFn: async () => { order.push('dispatch'); return { status: 204 }; },
      logger: { log: (line) => lines.push(line) },
      steps: {
        ...laneSteps(order),
        stage: async () => { order.push('stage'); return { staged: [], restore: async () => {} }; },
        push: () => order.push('snapshot'),
      },
    });

    assert.deepStrictEqual(order, [`origin:${nested.brandRoot}`], 'a dry run runs the read-only origin gate and no other step, the gh-pages heal included');
    assert.strictEqual(result.dispatched, false);
    assert.strictEqual(result.lane.mode, 'snapshot');
    assert.strictEqual(result.plan.body.ref, 'omega-deploy');

    // The workflow half of the plan, read off DISK so the preview costs no
    // network call: this fixture composed none, so it says so.
    assert.ok(lines.some((line) => line.includes('.github/workflows') && line.includes('omega-deploy')), `the dry run names the workflow plan and the branch the folder would go to (got ${JSON.stringify(lines)})`);
  });

  test('resolveDeployLane: a LINKED brand outside any git repo refuses BY NAME', () => {
    const { resolveDeployLane } = require('../../../src/deploy.js');

    // The shape: `omega i local` in a folder nobody ran `git init` in. The lane
    // it would otherwise pick is the snapshot one, which is built out of a git
    // index, so the push would die a step later on a raw
    // `fatal: not a git repository`.
    const loose = stageBrandTree({ linked: true });

    assert.throws(() => resolveDeployLane({ dir: loose.targetDir, execFn: () => { throw new Error('fatal: not a git repository'); } }), (error) => {
        assert.match(error.message, /a linked brand needs a git repo to snapshot from/);
        assert.match(error.message, /git init/, 'and the two ways out');
        assert.match(error.message, /omega i live/);
        return true;
      });
  });

  test('deployViaDispatch: a LINKED brand that owns its repo checks it is current, composes, then snapshots', async () => {
    const linked = stageBrandTree({ linked: true });
    const order = [];
    const steps = {
      ...laneSteps(order),
      stage: async () => { order.push('stage'); return { staged: ['@omega.js/web'], restore: async () => order.push('restore') }; },
      push: (options) => { order.push(`push:${options.ref}`); return 'abc1234567890'; },
      waitRef: async (options) => order.push(`waitRef:${options.ref}@${options.sha}`),
      wait: async () => order.push('wait'),
    };

    // GitHub registers a workflow from the repo's DEFAULT branch, and the
    // snapshot branch is not it: the composed workflow files reach that branch
    // through the deploy's own data-api commit, and NOTHING else does.
    await deployViaDispatch({
      workflow: 'website-build.yml',
      owner: 'acme',
      repo: 'acme-omega',
      dir: linked.targetDir,
      token: 'tok',
      execFn: (cmd) => (cmd.includes('--show-toplevel') ? `${linked.brandRoot}\n` : 'main\n'),
      fetchFn: async () => { order.push('dispatch'); return { status: 204 }; },
      steps,
    });

    assert.deepStrictEqual(order, [
      `origin:${linked.brandRoot}`,
      'defaultBranch',
      'heal',
      'behind:main',
      'workflows:main',
      'stage',
      'push:omega-deploy',
      'restore',
      'waitRef:omega-deploy@abc1234567890',
      'wait',
      'dispatch',
    ]);
  });

  test('deployViaDispatch: a snapshot the BRAND ROOT already pushed is dispatched against, never pushed again', async () => {
    const { laneLabel } = require('../../../src/deploy.js');
    const nested = stageBrandTree({ linked: true });
    const order = [];
    const lines = [];

    const result = await deployViaDispatch({
      workflow: 'desktop-build.yml',
      owner: 'omegajs-dev',
      repo: 'playground-omega',
      dir: nested.targetDir,
      token: 'tok',
      // The sha the brand-root fan-out put on this lane's ref before it
      // spawned a single target.
      snapshot: 'abc1234567890',
      logger: { log: (line) => lines.push(line) },
      execFn: () => `${nested.scratch}\n`,
      fetchFn: async () => { order.push('dispatch'); return { status: 204 }; },
      steps: {
        ...laneSteps(order),
        stage: async () => { order.push('stage'); return { staged: [], restore: async () => order.push('restore') }; },
        push: (options) => order.push(`push:${options.ref}`),
        waitRef: async () => order.push('waitRef'),
        wait: async (options) => order.push(`wait:${options.ref}`),
      },
    });

    assert.deepStrictEqual(order, ['wait:omega-deploy', 'dispatch'], 'no compare, no stage, no second push: the wait and the dispatch stay');
    assert.strictEqual(result.dispatched, true);
    assert.strictEqual(result.sha, 'abc1234567890', 'the run\'s snapshot is what this verb prints and follows');
    assert.strictEqual(result.plan.body.ref, 'omega-deploy', 'the dispatch runs the ref the root snapshot landed on');
    assert.ok(lines.some((line) => line.includes('abc1234')), 'the run says which snapshot it is dispatching against');

    // The dispatch line every verb prints carries the same sha, so a fan-out
    // log shows every target running the ONE snapshot.
    assert.strictEqual(laneLabel(result.lane, 'abc1234567890'), 'snapshot lane, ref omega-deploy @ abc1234');
    assert.strictEqual(laneLabel(result.lane), 'snapshot lane, ref omega-deploy', 'a verb that pushed its own snapshot prints what it always did');
  });

  test('deployViaDispatch: a snapshot sha on a repo-less brand is an ERROR: there is nothing to skip', async () => {
    const plain = stageBrandTree({ linked: false });
    const order = [];

    await assert.rejects(deployViaDispatch({
        workflow: 'website-build.yml',
        owner: 'acme',
        repo: 'acme-omega',
        dir: plain.brandRoot,
        token: 'tok',
        snapshot: 'abc1234567890',
        execFn: () => { throw new Error('not a git repository'); },
        fetchFn: async () => { order.push('dispatch'); return { status: 204 }; },
        steps: {
          ...laneSteps(order),
          push: () => order.push('snapshot'),
          wait: () => order.push('wait'),
        },
      }), (error) => {
        assert.match(error.message, /--snapshot/);
        assert.match(error.message, /dispatch lane/, 'the refusal names the lane this deploy is actually on');
        return true;
      });

    assert.deepStrictEqual(order, [], 'the refusal is before any step');
  });

  test('deliverLane: the one lane checks, composes, packs, pushes, restores, and returns the sha', async () => {
    const { deliverLane } = require('../../../src/deploy.js');
    const order = [];
    const lines = [];
    const waited = [];
    const composed = [];
    const lane = { mode: 'snapshot', ref: 'omega-deploy', nested: false, linked: true, repo: true, brandRoot: '/brand' };
    const steps = {
      // A linked lane regenerates its lock in the pack step: no gate
      lockfile: () => order.push('lockfile'),
      defaultBranch: async (options) => { order.push(`defaultBranch:${options.owner}/${options.repo}`); return 'main'; },
      heal: async (options) => { order.push(`heal:${options.current}`); return options.current; },
      behind: (options) => order.push(`behind:${options.cwd}@${options.branch}`),
      workflows: async (options) => {
        composed.push(options);
        order.push(`workflows:${options.owner}/${options.repo}#${options.branch}`);
        return { pushed: ['web-build.yml'], sha: 'def4567890123' };
      },
      stage: async ({ dir }) => { order.push(`stage:${dir}`); return { staged: ['@omega.js/web'], restore: async () => order.push('restore') }; },
      push: (options) => {
        assert.deepStrictEqual(options.require, ['omega_modules', 'package-lock.json'], 'the push force-adds the staged tarballs and the lockfile');
        order.push(`push:${options.owner}/${options.repo}#${options.ref}`);
        return 'abc1234567890';
      },
      // The push is not delivered until GitHub's own ref resolves to it:
      // a dispatch sent in the same second still reads the PREVIOUS commit.
      waitRef: async (options) => {
        waited.push(options);
        order.push(`waitRef:${options.owner}/${options.repo}#${options.ref}`);
      },
      wait: () => order.push('wait'),
    };

    const result = await deliverLane({
      lane,
      owner: 'acme',
      repo: 'acme-omega',
      token: 'tok',
      logger: { log: (line) => lines.push(line) },
      steps,
    });

    assert.deepStrictEqual(order, [
      'defaultBranch:acme/acme-omega',
      'heal:main',
      'behind:/brand@main',
      'workflows:acme/acme-omega#main',
      'stage:/brand',
      'push:acme/acme-omega#omega-deploy',
      'restore',
      'waitRef:acme/acme-omega#omega-deploy',
    ]);
    assert.strictEqual(composed[0].brandRoot, '/brand', 'the composed workflows are read from the brand folder');
    assert.strictEqual(waited[0].sha, 'abc1234567890', 'it waits for the very sha the push returned');
    assert.strictEqual(result.sha, 'abc1234567890', 'the sha every target of the run dispatches against');
    assert.ok(lines.some((line) => line.includes('Snapshotting /brand')), 'the delivery says what it is sending where');
  });

  test('deliverLane: a brand outside git delivers NOTHING', async () => {
    const order = [];
    const { deliverLane } = require('../../../src/deploy.js');
    const lane = { mode: 'dispatch', ref: 'omega-deploy', nested: false, linked: false, repo: false, brandRoot: '/brand' };
    const steps = {
      origin: () => order.push('origin'),
      lockfile: () => order.push('lockfile'),
      defaultBranch: async () => { order.push('defaultBranch'); return 'main'; },
      heal: async () => { order.push('heal'); return 'main'; },
      behind: () => order.push('behind'),
      workflows: async () => order.push('workflows'),
      stage: async () => { order.push('stage'); return { staged: [], restore: async () => {} }; },
      push: () => order.push('snapshot'),
      waitRef: async () => order.push('waitRef'),
      wait: () => order.push('wait'),
    };

    const result = await deliverLane({ lane, logger: { log: () => {} }, steps });
    assert.deepStrictEqual(order, ['origin'], 'no index to snapshot from: the origin gate alone (the dispatch still acts on the derived repo), and no git error');
    assert.strictEqual(result.sha, null, 'and no snapshot for anyone to dispatch against');
  });

  // ---- The registry lane's lockfile gate
  test('deliverLane: the REGISTRY lane gates the brand lockfile first, and a refusal stops before any network step', async () => {
    const { deliverLane } = require('../../../src/deploy.js');
    const order = [];
    const lane = { mode: 'snapshot', ref: 'omega-deploy', nested: true, linked: false, repo: true, brandRoot: '/brand' };

    await assert.rejects((() => deliverLane({
        lane,
        owner: 'acme',
        repo: 'acme-omega',
        token: 'tok',
        steps: {
          ...laneSteps(order),
          lockfile: (options) => {
            order.push(`lockfile:${options.root}`);
            throw new Error('/brand/package-lock.json disagrees with the manifests; run `omega i live`');
          },
          push: () => order.push('push'),
        },
      }))(), { message: /omega i live/ });

    assert.deepStrictEqual(order, ['origin:/brand', 'lockfile:/brand'], 'no default-branch read, no heal, no workflow push, no snapshot');
  });

  test('deployViaDispatch: a DRY RUN on the registry lane runs the real lockfile gate, and a linked one does not', async () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const plain = stageBrandTree({ linked: false });
    const linked = stageBrandTree({ linked: true });
    const base = {
      workflow: 'web-build.yml',
      owner: 'acme',
      repo: 'acme-omega',
      dryRun: true,
      fetchFn: async () => { throw new Error('a dry run never fetches'); },
    };

    // No lock at all: the runner's `npm ci` would die, so the plan refuses now.
    await assert.rejects(deployViaDispatch({ ...base, dir: plain.targetDir, execFn: () => `${plain.scratch}\n` }), (error) => {
        assert.strictEqual(error.refusal, true);
        assert.match(error.message, /has no package-lock\.json/);
        assert.match(error.message, /omega i live/);
        return true;
      });

    // The local era's link in the lock: refused by name.
    const lockPath = path.join(plain.brandRoot, 'package-lock.json');
    const lock = (web) => JSON.stringify({ lockfileVersion: 3, packages: { '': {}, 'node_modules/@omega.js/web': web } });
    fs.writeFileSync(lockPath, lock({ resolved: '../../packages/web', link: true }));
    await assert.rejects(deployViaDispatch({ ...base, dir: plain.targetDir, execFn: () => `${plain.scratch}\n` }), { message: /targets\/site: @omega\.js\/web \^0\.1\.0 is locked as a link to \.\.\/\.\.\/packages\/web/ });

    // A registry entry satisfying `^0.1.0`: the plan goes through.
    fs.writeFileSync(lockPath, lock({ version: '0.1.4', resolved: 'https://registry.npmjs.org/@omega.js/web/-/web-0.1.4.tgz' }));
    const result = await deployViaDispatch({ ...base, dir: plain.targetDir, execFn: () => `${plain.scratch}\n` });
    assert.strictEqual(result.dispatched, false);
    assert.strictEqual(result.lane.linked, false);

    // Linked, no lock at all: the pack step writes that lane's lock, so no gate.
    const linkedResult = await deployViaDispatch({ ...base, dir: linked.targetDir, execFn: () => `${linked.scratch}\n` });
    assert.strictEqual(linkedResult.lane.linked, true);
    assert.strictEqual(linkedResult.dispatched, false);
  });

  // ---- The origin gate
  test('deliverLane: an origin that is not the derived source repo REFUSES first, before the lockfile, a read or a push', async () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const { deliverLane } = require('../../../src/deploy.js');
    const { assertOriginMatches } = require('../../../src/git-remote.js');
    const plain = stageBrandTree({ linked: false });
    const order = [];

    // A real checkout whose origin a transfer left behind: the config derives
    // Acme-Org/acme-omega, and the snapshot would be pushed there.
    fs.writeFileSync(path.join(plain.brandRoot, 'config', 'omega.json5'), '{ brand: { id: \'acme\' }, repo: { owner: \'Acme-Org\' } }');
    withOrigin(plain.brandRoot, 'https://github.com/Other-Org/acme-omega.git');

    await assert.rejects((() => deliverLane({
        lane: { mode: 'snapshot', ref: 'omega-deploy', nested: false, linked: false, repo: true, brandRoot: plain.brandRoot },
        owner: 'Acme-Org',
        repo: 'acme-omega',
        token: 'tok',
        steps: {
          ...laneSteps(order),
          // The REAL gate, recorded: the steps seam carries the order, git and
          // the config load are real.
          origin: (options) => {
            order.push('origin');
            assertOriginMatches({ dir: options.root });
          },
          push: () => order.push('push'),
          waitRef: async () => order.push('waitRef'),
        },
      }))(), (error) => {
        assert.strictEqual(error.message, 'origin is Other-Org/acme-omega but config derives Acme-Org/acme-omega: fix repo.owner in config/omega.json5 or move the repo');
        return true;
      });

    assert.deepStrictEqual(order, ['origin'], 'no lockfile gate, no default-branch read, no workflow push, no snapshot');
  });

  test('deliverLane: the DEFAULT origin step is the real gate: a drifted checkout refuses with no step injected', async () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const { deliverLane } = require('../../../src/deploy.js');
    const plain = stageBrandTree({ linked: false });

    fs.writeFileSync(path.join(plain.brandRoot, 'config', 'omega.json5'), '{ brand: { id: \'acme\' }, repo: { owner: \'Acme-Org\' } }');
    withOrigin(plain.brandRoot, 'git@github.com:Acme-Org/acme-site.git');

    // No `steps` at all: LANE_STEPS as shipped. Were the origin step not wired
    // to the gate, the real lockfile gate would refuse next (this fixture has
    // no lock), with another message, and nothing here reaches the network.
    await assert.rejects((() => deliverLane({
        lane: { mode: 'snapshot', ref: 'omega-deploy', nested: false, linked: false, repo: true, brandRoot: plain.brandRoot },
        owner: 'Acme-Org',
        repo: 'acme-omega',
        token: 'tok',
      }))(), (error) => {
        assert.strictEqual(error.message, 'origin is Acme-Org/acme-site but config derives Acme-Org/acme-omega: fix repo.owner in config/omega.json5 or move the repo');
        return true;
      });
  });

  // ---- The one snapshot of a deploy and of a check
  test('snapshotBrand: a check is sent the packed files and the company layer alone, whatever else the brand folder holds, and the deploy branch stays', async () => {
    const world = linkedWorld({ company: true });
    const { brandRoot, bare } = world;
    jetpack.write(path.join(brandRoot, 'targets', 'site', 'src', 'page.md'), 'edited and not committed\n');
    jetpack.write(path.join(brandRoot, 'notes.txt'), 'never added\n');
    const deployed = revOf(bare, 'omega-deploy');

    const sha = await send(world, CHECK);

    assert.strictEqual(revOf(bare, 'omega-checks'), sha);
    assert.deepStrictEqual(treeOf(bare, 'omega-checks'), ['config/company-resolved.json5', 'config/company-resolved/themes/acme/_theme.js', ...PACKED]);
    const manifest = JSON.parse(runOk('git', ['show', 'omega-checks:targets/site/package.json'], { cwd: bare }));
    assert.deepStrictEqual(manifest.dependencies, { '@omega.js/web': 'file:../../omega_modules/omega.js-web-1.0.0.tgz' }, 'the manifest names the tarball beside it');
    assert.strictEqual(revOf(bare, 'omega-deploy'), deployed);
  });

  test('snapshotBrand: a deploy and a check of one brand send the same packed packages, manifests and lockfile, byte for byte', async () => {
    const world = linkedWorld();

    await send(world, DEPLOY);
    await send(world, CHECK);

    const deployed = blobsOf(world.bare, 'omega-deploy');
    assert.deepStrictEqual(blobsOf(world.bare, 'omega-checks'), Object.fromEntries(PACKED.map((file) => [file, deployed[file]])));
  });

  test('snapshotBrand: a check started during a deploy of the same brand packs only once the deploy has put the files back', { timeout: SPAWN_TIMEOUT * 3 }, async (t) => {
    const { brandRoot } = linkedWorld();
    const notes = mkTmp('omega-two-runs-');
    const [ORDER, GO] = ['order', 'go'].map((name) => path.join(notes, name));
    const order = () => (jetpack.read(ORDER) ?? '').trim().split('\n');
    const begin = (NAME, extra = {}) => {
      const one = start(process.execPath, ['-e', RUN], { cwd: brandRoot, env: ownEnv({ NAME, ORDER, ...extra }) });
      t.after(() => one.end('SIGKILL'));
      return one;
    };

    const deploy = begin('deploy', { GO });
    await t.waitFor(() => assert.ok(order().includes('deploy packs'), deploy.output()), { timeout: SPAWN_TIMEOUT });
    const checks = begin('checks');
    await t.waitFor(() => assert.ok(order().includes('checks starts'), checks.output()), { timeout: SPAWN_TIMEOUT });
    // A window for a check that waits for nobody: it would pack, or refuse the manifest the deploy has respelled
    await happensWithin(t, () => assert.ok(order().includes('checks packs') || checks.child.exitCode !== null), { timeout: 1500, interval: 50 });
    jetpack.write(GO, '');
    const ends = [await deploy.done, await checks.done];

    assert.deepStrictEqual(ends.map(({ status }) => status), [0, 0], `${deploy.output()}\n${checks.output()}`);
    assert.deepStrictEqual(order(), ['deploy starts', 'deploy packs', 'checks starts', 'deploy put the files back', 'checks packs', 'checks put the files back']);
  });

  for (const [what, options] of [['a deploy', DEPLOY], ['a check', CHECK]]) {
    test(`snapshotBrand: ${what} has put the brand's files back by its first call to GitHub, the company layer gone, and leaves alone what is saved after`, async () => {
      const world = linkedWorld({ company: true });
      const { fetchFn } = mirrorApi(world.bare);
      const atFirst = [];

      await send(world, {
        ...options,
        fetchFn: (...call) => {
          if (atFirst.length === 0) {
            atFirst.push(uncommitted(world.brandRoot));
            jetpack.append(path.join(world.brandRoot, 'package.json'), '\n');
          }
          return fetchFn(...call);
        },
      });

      assert.deepStrictEqual(atFirst, ['']);
      assert.strictEqual(uncommitted(world.brandRoot), 'M package.json');
      assert.ok(treeOf(world.bare, options.ref).includes('omega_modules/omega.js-web-1.0.0.tgz'), 'the snapshot holds the packed files all the same');
    });
  }

  test('snapshotBrand: a run killed with the files staged leaves them to the next one, which puts them back, says so in one line, and sends no old tarball', { timeout: SPAWN_TIMEOUT * 3 }, async (t) => {
    const world = linkedWorld();
    const { brandRoot, bare, env } = world;
    const STAGED = path.join(mkTmp('omega-killed-'), 'staged');
    const killed = start(process.execPath, ['-e', HELD], { cwd: brandRoot, env: { ...env, STAGED } });
    t.after(() => killed.end('SIGKILL'));
    await t.waitFor(() => assert.strictEqual(jetpack.exists(STAGED), 'file', killed.output()), { timeout: SPAWN_TIMEOUT });
    await killed.end('SIGKILL');
    assert.notStrictEqual(uncommitted(brandRoot), '', 'the brand still stands staged');
    jetpack.write(path.join(brandRoot, '..', 'packages', 'web', 'index.js'), 'module.exports = 2;\n');
    const said = [];

    await send(world, { ...DEPLOY, logger: { log: (line) => said.push(line) } });

    assert.strictEqual(uncommitted(brandRoot), '');
    assert.strictEqual(said.filter((line) => line.includes('put back')).length, 1, said.join('\n'));
    const packed = runOk('sh', ['-c', 'git show omega-deploy:omega_modules/omega.js-web-1.0.0.tgz | tar -xzOf - package/index.js'], { cwd: bare });
    assert.strictEqual(packed, 'module.exports = 2;\n');
    assert.deepStrictEqual(treeOf(bare, 'omega-deploy').filter((file) => file.startsWith('.omega/')), [], 'no record of a stage rides');
  });

  test('snapshotBrand: a process that ends with the files staged puts them back on its way out, and lets go of the brand\'s lock', async () => {
    const { brandRoot, env } = linkedWorld();
    const STAGED = path.join(mkTmp('omega-ended-'), 'staged');

    const ended = start(process.execPath, ['-e', HELD], { cwd: brandRoot, env: { ...env, STAGED, EXITS: '1' } });
    const { status } = await ended.done;

    assert.strictEqual(status, 3, ended.output());
    assert.strictEqual(jetpack.exists(STAGED), 'file', 'the files were staged');
    assert.strictEqual(uncommitted(brandRoot), '');
    assert.deepStrictEqual(jetpack.list(path.join(brandRoot, '.omega')), []);
  });

  // A git that adds the files holds the whole process, so no program of omega's is there to pass the stop on
  test('snapshotBrand: a Ctrl+C while git holds the process puts the files back, and ends the run as a stop', { skip: process.platform === 'win32' && 'no signal reaches a process on Windows', timeout: SPAWN_TIMEOUT * 3 }, async (t) => {
    const { brandRoot, env } = linkedWorld();
    const tmp = mkTmp('omega-ctrl-c-');
    const [ADDING, GO] = ['adding', 'go'].map((name) => path.join(tmp, name));
    const git = path.join(tmp, 'bin', 'git');
    jetpack.write(git, `#!/bin/sh\nif [ "$1" = add ]; then : > "$ADDING"; while [ ! -e "$GO" ]; do sleep 0.05; done; fi\nexec "${runOk('sh', ['-c', 'command -v git']).trim()}" "$@"\n`, { mode: '755' });
    const deploy = start(process.execPath, ['-e', HELD], { cwd: brandRoot, detached: true, env: { ...env, ADDING, GO, PATH: `${path.dirname(git)}${path.delimiter}${process.env.PATH}` } });
    t.after(async () => {
      jetpack.write(GO, '');
      await deploy.end('SIGKILL');
    });
    await t.waitFor(() => assert.strictEqual(jetpack.exists(ADDING), 'file', deploy.output()), { timeout: SPAWN_TIMEOUT });

    process.kill(-deploy.child.pid, 'SIGINT');
    const { status } = await deploy.done;

    assert.strictEqual(status, 130, deploy.output());
    assert.strictEqual(uncommitted(brandRoot), '');
  });

  test('deliverLane: the run\'s stop reaches each step that starts a program, and ends the wait for a GitHub that never answers', async () => {
    const { deliverLane } = require('../../../src/deploy.js');
    const stop = askedStop();
    const handed = [];

    await assert.rejects(deliverLane({
      lane: { mode: 'snapshot', ref: 'omega-deploy', nested: false, linked: true, repo: true, brandRoot: mkTmp('omega-stopped-lane-') },
      owner: 'acme',
      repo: 'acme-omega',
      token: 'tok',
      stop,
      fetchFn: () => {
        stop.stopNow('SIGINT');
        return new Promise(() => {});
      },
      steps: {
        ...laneSteps([]),
        behind: (options) => handed.push(options.stop),
        stage: async (options) => {
          handed.push(options.stop);
          return { staged: [], restore: async () => {} };
        },
        push: async (options) => {
          handed.push(options.stop);
          return 'a'.repeat(40);
        },
      },
    }), { stopped: 'SIGINT', exitCode: 130 });

    assert.strictEqual(handed.length, 3);
    assert.ok(handed.every((one) => one === stop));
  });

  for (const [what, [file, leave]] of Object.entries(UNCOMMITTED)) {
    test(`snapshotBrand: a check refuses ${what}: it names the file, and packs and sends nothing`, async () => {
      const world = linkedWorld();
      const git = (...args) => runOk('git', args, { cwd: world.brandRoot }).trim();
      leave(path.join(world.brandRoot, file), git);
      const ran = [];

      await assert.rejects(send(world, {
        ...CHECK,
        steps: {
          stage: async () => { ran.push('stage'); return { staged: [], restore: async () => {} }; },
          push: async () => { ran.push('push'); return 'a'.repeat(40); },
        },
      }), { message: `${file} is not committed as it stands, so no packed omega was sent for ${git('rev-parse', 'HEAD').slice(0, 7)}.` });

      assert.deepStrictEqual(ran, []);
    });
  }
});
