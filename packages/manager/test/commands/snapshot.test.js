/**
 * `omega snapshot` at a brand root, the verb its pre-push hook starts: the packed omega
 * of the commit checked out, sent to the branch a check of that commit reads. The real
 * CLI in a process of its own, with real npm and real git. The brand's repo on GitHub is
 * a bare one git is told to use in its place, and GitHub's API answers from that same
 * repo, so nothing leaves this machine.
 */
const assert = require('node:assert/strict');
const { describe, test, mkTmp, start, runOk, alive, pidIn, machineEnv, SPAWN_TIMEOUT } = require('@omega.js/devkit/test');
const { npmEnv, writeLock } = require('@omega.js/devkit/test/loopback-registry');
const { once } = require('node:events');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { stripVTControlCharacters } = require('node:util');
const jetpack = require('fs-jetpack');

// The started verb inherits it: no real `claude`, `gh` or npu
require('../lib/machine-floor.js');

const CLI_RUN = require.resolve('../../src/cli-run.js');

// Loaded ahead of the verb: GitHub's API as it answers for the bare repo. Any other request ends the
// run, a read or a write of a workflow file included. Where the case names the file GITHUB_MUTE, the first
// call after the pack notes there that it was asked, and is never answered.
const GITHUB_API = `const { spawnSync } = require('node:child_process');
globalThis.fetch = async (url, { method = 'GET' } = {}) => {
  const asked = method + ' ' + String(url).replace('https://api.github.com/repos/acme/acme-omega', '').split('?')[0];
  if (process.env.GITHUB_MUTE && asked === 'GET /git/ref/heads/omega-checks') {
    require('node:fs').writeFileSync(process.env.GITHUB_MUTE, '');
    return new Promise(() => {});
  }
  const { stdout } = spawnSync('git', ['for-each-ref', '--format=%(refname:lstrip=2) %(objectname)', 'refs/heads'], { cwd: process.env.GITHUB_REPO, encoding: 'utf8' });
  const heads = new Map(stdout.split('\\n').filter(Boolean).map((line) => line.split(' ')));
  if (asked === 'GET ') return Response.json({ default_branch: 'main' });
  if (asked === 'GET /branches') return Response.json([...heads].map(([name, sha]) => ({ name, commit: { sha } })));
  const name = /^GET \\/git\\/ref\\/heads\\/(.+)$/.exec(asked)?.[1];
  if (name === undefined) throw new Error('the verb asked GitHub for ' + asked);
  if (heads.has(name)) return Response.json({ object: { sha: heads.get(name) } });
  if (heads.size === 0) return Response.json({ message: 'Git Repository is empty.' }, { status: 409 });
  return Response.json({ message: 'Not Found' }, { status: 404 });
};
`;

// Loaded ahead of a verb that runs out of its time: the five minutes are up once the file LIMIT_AT stands, by
// whichever timer it waits them out with. Every other wait keeps its own time.
const LIMIT_UP = `const fs = require('node:fs');
const timers = require('node:timers');
const promises = require('node:timers/promises');
const { setTimeout: later, setInterval: every, clearInterval: drop } = timers;
const [delay, abortIn] = [promises.setTimeout, AbortSignal.timeout];
const isLimit = (ms) => ms === 5 * 60 * 1000;
const underWay = new Promise((resolve) => {
  const look = every(() => {
    if (!fs.existsSync(process.env.LIMIT_AT)) return;
    drop(look);
    resolve();
  }, 20);
});
globalThis.setTimeout = timers.setTimeout = (run, ms, ...rest) => {
  if (!isLimit(ms)) return later(run, ms, ...rest);
  underWay.then(() => run(...rest));
  return later(() => {}, 0);
};
promises.setTimeout = (ms, value, options) => (isLimit(ms) ? underWay.then(() => value) : delay(ms, value, options));
AbortSignal.timeout = (ms) => {
  if (!isLimit(ms)) return abortIn.call(AbortSignal, ms);
  const end = new AbortController();
  underWay.then(() => end.abort(new DOMException('The time is up', 'TimeoutError')));
  return end.signal;
};
`;

// What npm runs as it packs the linked package: a note that the pack began, held open where a case asks for it
const PACKING = `require('node:fs').writeFileSync(process.env.PACKING, String(process.pid));
if (process.env.PACK_HOLDS) setInterval(() => {}, 1000);
`;

const CONFIG = `{
  brand: { id: 'acme', name: 'Acme', url: 'https://acme.test' },
  repo: { provider: 'github', owner: 'acme' },
  targets: { site: { type: 'web' } },
}
`;

/**
 * A brand committed whole to its repo, the checkout its omega comes from, and its repo on GitHub.
 * @param {{ linked?: boolean, nested?: boolean, onGitHub?: boolean }} [shape] - Whether omega is linked to the checkout or a
 *   registry version, whether the brand sits in a repo around it, and whether GitHub holds its commit yet
 * @returns {{ at: function(...string): string, brandRoot: string, repo: string, head: string, env: object }} A path in the
 *   case's folder, the brand, the repo it is in, the commit checked out, and the env of a machine of the case's own
 */
function brandWorld({ linked = true, nested = false, onGitHub = true } = {}) {
  const base = mkTmp('omega-snapshot-verb-');
  const at = (...parts) => path.join(base, ...parts);
  const brandRoot = at('work', 'brand');
  const web = { name: '@omega.js/web', version: '1.0.0', main: 'index.js', files: ['index.js'], scripts: { prepack: `node "${at('packing.js')}"` } };
  const files = {
    'github-api.js': GITHUB_API,
    'limit-up.js': LIMIT_UP,
    'packing.js': PACKING,
    gitconfig: `[user]\n\tname = Fixture\n\temail = fixture@example.com\n[url "${pathToFileURL(at('github')).href}/"]\n\tinsteadOf = https://github.com/\n`,
    'work/packages/web/package.json': web,
    'work/packages/web/index.js': 'module.exports = 1;\n',
    'work/brand/.gitignore': 'node_modules/\n.omega/\nlogs/\n',
    'work/brand/.github/workflows/site-build.yml': 'name: site\n',
    'work/brand/config/omega.json5': CONFIG,
    'work/brand/package.json': { name: 'acme', version: '0.0.1', private: true, workspaces: ['targets/*'], devDependencies: { '@omega.js/web': linked ? 'file:../packages/web' : '1.0.0' } },
    'work/brand/targets/site/package.json': { name: 'acme-site', version: '0.0.1', private: true, dependencies: { '@omega.js/web': linked ? 'file:../../../packages/web' : '1.0.0' } },
  };
  for (const [file, contents] of Object.entries(files)) jetpack.write(at(file), contents);
  jetpack.dir(at('home'));
  writeLock(brandRoot, null, linked
    ? { '../packages/web': web, 'node_modules/@omega.js/web': { resolved: '../packages/web', link: true } }
    : { 'node_modules/@omega.js/web': { version: '1.0.0', resolved: 'https://registry.npmjs.org/@omega.js/web/-/web-1.0.0.tgz' } });

  const { PATH, npm_config_userconfig, npm_config_cache, npm_config_update_notifier } = npmEnv();
  const env = machineEnv(at('home'), {
    PATH, npm_config_userconfig, npm_config_cache, npm_config_update_notifier,
    OMEGA_SKIP_FRESHNESS: '1', GH_TOKEN: 'fixture', GITHUB_REPO: at('github', 'acme', 'acme-omega.git'), PACKING: at('packing'),
    XDG_CONFIG_HOME: undefined, GIT_CONFIG_GLOBAL: at('gitconfig'), GIT_CONFIG_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: 'file',
  }, (key) => key.startsWith('GIT_'));

  const repo = nested ? at('work') : brandRoot;
  const git = (...args) => runOk('git', args, { cwd: repo, env }).trim();
  git('init', '-q', '-b', 'main');
  git('add', '-A');
  git('commit', '-qm', 'the brand');
  git('remote', 'add', 'origin', 'https://github.com/acme/acme-omega.git');
  if (onGitHub) git('clone', '-q', '--bare', repo, env.GITHUB_REPO);
  else git('init', '-q', '--bare', env.GITHUB_REPO);
  return { at, brandRoot, repo, head: git('rev-parse', 'HEAD'), env };
}

/**
 * Start `omega snapshot` at a world's brand root.
 * @param {object} t - The case; its end ends whatever of the run is left
 * @param {object} world - From brandWorld()
 * @param {{ args?: string[], limitAt?: string }} [options] - What is typed after the verb, the file whose coming is the
 *   end of its time, and more of its environment
 * @returns {object} The started verb
 */
function begin(t, { at, brandRoot, env }, { args = [], limitAt, ...more } = {}) {
  const preloads = limitAt ? ['github-api.js', 'limit-up.js'] : ['github-api.js'];
  const verb = start(process.execPath, [...preloads.flatMap((file) => ['--require', at(file)]), CLI_RUN, 'snapshot', ...args], {
    cwd: brandRoot, env: { ...env, ...more, LIMIT_AT: limitAt }, detached: true, timeout: SPAWN_TIMEOUT * 2,
  });
  t.after(async () => {
    const pack = pidIn(at('packing'));
    if (pack > 0 && alive(pack)) process.kill(pack, 'SIGKILL');
    await verb.end('SIGKILL');
  });
  return verb;
}

/** How a started verb ended, and what it printed, without colors. */
async function endOf(verb) {
  const { status } = await verb.done;
  return { status, output: stripVTControlCharacters(verb.output()) };
}

/** Run the verb to its end, as begin() starts it. */
const snapshot = (t, world, options) => endOf(begin(t, world, options));

/** Put a hook in a repo's hooks folder, its own text after the shell's line. */
function writeHook(folder, name, text) {
  const file = path.join(folder, 'hooks', name);
  jetpack.write(file, `#!/bin/sh\n${text}\n`);
  fs.chmodSync(file, 0o755);
}

// What can leave the verb waiting once the files are packed, by the part of GitHub that is asked and never answers: each
// notes in the file <asked> that it was, and gives the more of the environment the verb needs for it
const SILENT = {
  'GitHub\'s API': async (t, world, asked) => ({ GITHUB_MUTE: asked }),
  'the git of GitHub': async (t, world, asked) => {
    const sockets = [];
    const server = net.createServer((socket) => {
      sockets.push(socket.on('error', () => {}));
      jetpack.write(asked, '');
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => {
      sockets.forEach((socket) => socket.destroy());
      server.close();
    });
    jetpack.append(world.at('gitconfig'), `[url "http://127.0.0.1:${server.address().port}/"]\n\tinsteadOf = https://github.com/acme/\n`);
    return { GIT_ALLOW_PROTOCOL: 'file:http' };
  },
};

/** Whether npm began to pack the world's linked package. */
const packed = ({ at }) => fs.existsSync(at('packing'));

/** Each branch GitHub holds of the brand, to the messages of its commits, the newest first. */
function branches({ env }) {
  const git = (...args) => runOk('git', args, { cwd: env.GITHUB_REPO, env }).split('\n').filter(Boolean);
  return Object.fromEntries(git('for-each-ref', '--format=%(refname:lstrip=2)', 'refs/heads').map((name) => [name, git('log', '--format=%s', name)]));
}

/** What is not in the repo's commit as it stands: a file changed, new or gone, by git's own list. */
const uncommitted = ({ repo, env }) => runOk('git', ['status', '--porcelain'], { cwd: repo, env });

describe('omega snapshot', () => {
  test('a linked brand sends one snapshot to omega-checks, the packed files alone, under the message naming its commit', { timeout: SPAWN_TIMEOUT * 3 }, async (t) => {
    const world = brandWorld();

    const { status, output } = await snapshot(t, world);

    assert.strictEqual(status, 0, output);
    assert.deepStrictEqual(branches(world), { main: ['the brand'], 'omega-checks': [`chore(checks): snapshot ${world.head}`] });
    assert.deepStrictEqual(runOk('git', ['ls-tree', '-r', '--name-only', 'omega-checks'], { cwd: world.env.GITHUB_REPO, env: world.env }).trim().split('\n').sort(), [
      'omega_modules/omega.js-web-1.0.0.tgz', 'package-lock.json', 'package.json', 'targets/site/package.json',
    ]);
    assert.strictEqual(uncommitted(world), '');
  });

  test('--dry-run names in one line what would be sent, and packs, changes and sends nothing', async (t) => {
    const world = brandWorld();

    const { status, output } = await snapshot(t, world, { args: ['--dry-run'] });

    assert.strictEqual(status, 0, output);
    const plan = output.split('\n').filter((line) => line.includes('⊘ Dry run: would '));
    assert.strictEqual(plan.length, 1, output);
    for (const word of [world.head.slice(0, 7), 'acme/acme-omega#omega-checks']) assert.ok(plan[0].includes(word), output);
    assert.strictEqual(packed(world), false);
    assert.deepStrictEqual(branches(world), { main: ['the brand'] });
    assert.strictEqual(uncommitted(world), '');
    assert.strictEqual(fs.existsSync(world.at('home', '.omega', 'brands.json')), false, 'nor is the machine\'s brand list');
  });

  for (const [label, args] of [['stops it', []], ['stops a --dry-run too', ['--dry-run']]]) {
    test(`a manifest that is not committed as it stands ${label}, with exit 1 and the file named, before anything is packed or sent`, async (t) => {
      const world = brandWorld();
      jetpack.append(path.join(world.brandRoot, 'targets', 'site', 'package.json'), '\n');

      const { status, output } = await snapshot(t, world, { args });

      assert.strictEqual(status, 1, output);
      assert.ok(output.includes(`targets/site/package.json is not committed as it stands, so no packed omega was sent for ${world.head.slice(0, 7)}.`), output);
      assert.strictEqual(packed(world), false);
      assert.deepStrictEqual(branches(world), { main: ['the brand'] });
    });
  }

  for (const [label, shape] of [['on registry versions', { linked: false }], ['inside another repo', { nested: true }]]) {
    test(`a brand ${label} packs and sends nothing, and exits 0`, async (t) => {
      const world = brandWorld(shape);

      const { status, output } = await snapshot(t, world);

      assert.strictEqual(status, 0, output);
      assert.strictEqual(packed(world), false);
      assert.deepStrictEqual(branches(world), { main: ['the brand'] });
    });
  }

  // GitHub makes the first branch it is sent the default one
  test('a repo with no commit on GitHub is sent nothing, and the line says to run it after the first push', async (t) => {
    const world = brandWorld({ onGitHub: false });

    const { output } = await snapshot(t, world);

    assert.strictEqual(packed(world), false);
    assert.deepStrictEqual(branches(world), {});
    assert.match(output, /\bpush\b.*npx omega snapshot|npx omega snapshot.*\bpush\b/s);
  });

  test('a push the repo\'s own pre-push guard refuses exits 1 with the guard\'s reason, and every file of the brand is back', { timeout: SPAWN_TIMEOUT * 3 }, async (t) => {
    const world = brandWorld();
    writeHook(path.join(world.brandRoot, '.git'), 'pre-push', 'echo "guard: nobody passed this push" >&2\nexit 1');

    const { status, output } = await snapshot(t, world);

    assert.strictEqual(status, 1, output);
    assert.match(output, /guard: nobody passed this push/);
    assert.deepStrictEqual(branches(world), { main: ['the brand'] });
    assert.strictEqual(uncommitted(world), '');
  });

  test('a pack that outlasts the limit is ended with everything under it, says so, and every file of the brand is back', { skip: process.platform === 'win32' && 'no signal reaches a process on Windows', timeout: SPAWN_TIMEOUT * 3 }, async (t) => {
    const world = brandWorld();

    const { status, output } = await snapshot(t, world, { limitAt: world.at('packing'), PACK_HOLDS: '1' });

    assert.notStrictEqual(status, 0, output);
    assert.match(output, /\b(5|five) min/i);
    assert.strictEqual(packed(world), true, output);
    assert.strictEqual(alive(pidIn(world.at('packing'))), false, 'the pack is still running');
    assert.deepStrictEqual(branches(world), { main: ['the brand'] });
    assert.strictEqual(uncommitted(world), '');
  });

  for (const [what, keepSilent] of Object.entries(SILENT)) {
    test(`${what} never answers: the limit ends the wait with exit 1 and says so, every file of the brand is back, and its lock is free`, { skip: process.platform === 'win32' && 'no signal reaches a process on Windows', timeout: SPAWN_TIMEOUT * 3 }, async (t) => {
      const world = brandWorld();
      const asked = world.at('asked');

      const { status, output } = await snapshot(t, world, { limitAt: asked, ...await keepSilent(t, world, asked) });

      assert.strictEqual(jetpack.exists(asked), 'file', output);
      assert.strictEqual(status, 1, output);
      assert.match(output, /\b(5|five) min/i);
      assert.strictEqual(uncommitted(world), '');
      assert.deepStrictEqual(jetpack.list(path.join(world.brandRoot, '.omega')), []);
    });
  }

  for (const [what, ask, code] of [
    ['the limit', () => {}, 0],
    ['a Ctrl+C', (verb) => verb.child.kill('SIGINT'), 130],
  ]) {
    test(`${what} during a push that goes through: the verb says the snapshot was sent, and exits ${code}`, { skip: process.platform === 'win32' && 'no signal reaches a process on Windows', timeout: SPAWN_TIMEOUT * 3 }, async (t) => {
      const world = brandWorld();
      const [receiving, answer] = ['receiving', 'answer'].map((name) => world.at(name));
      // The bare repo takes the push once the verb has heard its stop
      writeHook(world.env.GITHUB_REPO, 'pre-receive', `: > "${receiving}"\nwhile [ ! -e "${answer}" ]; do sleep 0.05; done`);
      const verb = begin(t, world, code === 0 ? { limitAt: receiving } : {});
      t.after(() => jetpack.write(answer, ''));
      await t.waitFor(() => assert.strictEqual(jetpack.exists(receiving), 'file', verb.output()), { timeout: SPAWN_TIMEOUT });

      ask(verb);
      await t.waitFor(() => assert.match(verb.output(), /finishing the publish step/), { timeout: SPAWN_TIMEOUT });
      jetpack.write(answer, '');
      const { status, output } = await endOf(verb);

      assert.strictEqual(status, code, output);
      assert.match(output, /The packed omega was sent/);
      assert.deepStrictEqual(branches(world)['omega-checks'], [`chore(checks): snapshot ${world.head}`]);
    });
  }

  // omega's own push starts the brand's hooks too, and the run that pushes holds the brand's lock
  test('a brand whose own pre-push hook calls the verb sends one snapshot: the call under omega\'s push ends with exit 0 and no line', { timeout: SPAWN_TIMEOUT * 3 }, async (t) => {
    const world = brandWorld();
    const called = world.at('called');
    writeHook(path.join(world.brandRoot, '.git'), 'pre-push', `"${process.execPath}" --require "${world.at('github-api.js')}" "${CLI_RUN}" snapshot < /dev/null > "${called}" 2>&1\necho "exit $?" >> "${called}"`);

    const { status, output } = await snapshot(t, world);

    assert.strictEqual(status, 0, output);
    assert.strictEqual(jetpack.read(called), 'exit 0\n');
    assert.deepStrictEqual(branches(world)['omega-checks'], [`chore(checks): snapshot ${world.head}`]);
  });
});
