/**
 * omega-bin dispatcher — context detection (target framework / brand root) +
 * dispatch. Real execution, no mocks: committed fixtures for detection, an
 * temp-dir scratch with a fake installed package for each dispatch case.
 */
const assert = require('node:assert/strict');
// The kit's `run` is `runChild` here: `run` is the dispatcher under test.
const {
  describe, test, mkTmp, writeTree, run: runChild, start, alive, pidIn, describeRun, captureConsole, SPAWN_TIMEOUT,
} = require('@omega.js/devkit/test');
const { startRegistry } = require('@omega.js/devkit/test/loopback-registry');
const { recordTools, NO_RECORDED_TOOLS, NPM_STAND_IN } = require('@omega.js/devkit/test/recorded-tools');
const fs = require('fs');
const path = require('path');

const { findTarget, isBrandRoot, isBoxVerbArgv, TARGET_SUBDIRS, MANAGER, run } = require('../../../src/omega-bin.js');
const { commandOnPath } = require('../../../src/command-path.js');
const { day, npmEnv } = require('../../lib/_aged-package.js');

const FIXTURES = path.join(__dirname, '..', '..', 'fixtures', 'local');
const BRAND = path.join(FIXTURES, 'brand');
const DISPATCH = path.join(__dirname, '..', '..', 'fixtures', 'dispatch');

// ─── TARGET_SUBDIRS: functions/ and dist/ are target VIEWS, never roots ───

/**
 * A backend target staged by `omega build`: the target root declares the framework,
 * and dist/ carries the GENERATED tree — a derived manifest (runtime
 * dependencies only, so a devDependency-declared framework is absent from it)
 * beside the composed config/omega.json5.
 * @returns {{ brandRoot: string, targetDir: string, distDir: string }}
 */
function makeStagedBackend() {
  const scratch = mkTmp('omega-bin-staged-');
  const brandRoot = path.join(scratch, 'acme');
  const targetDir = path.join(brandRoot, 'targets', 'backend-api');
  const distDir = path.join(targetDir, 'dist');

  fs.mkdirSync(path.join(brandRoot, '.git'), { recursive: true }); // bound the walk
  fs.mkdirSync(path.join(brandRoot, 'config'), { recursive: true });
  fs.mkdirSync(path.join(distDir, 'config'), { recursive: true });
  fs.writeFileSync(path.join(brandRoot, 'config', 'omega.json5'), '{ brand: { id: "acme" } }\n');
  fs.writeFileSync(
    path.join(targetDir, 'package.json'),
    JSON.stringify({ name: 'acme-backend', devDependencies: { '@omega.js/backend': '*' } })
  );
  fs.writeFileSync(
    path.join(distDir, 'package.json'),
    JSON.stringify({ name: 'acme-backend-functions', dependencies: { 'firebase-admin': '^13.0.0' } })
  );
  fs.writeFileSync(
    path.join(distDir, 'config', 'omega.json5'),
    '// Staged by `omega build`\n{ "brand": { "id": "acme" } }\n'
  );

  return { brandRoot, targetDir, distDir };
}

/** A fake @omega.js/manager installed under `root`, whose CLI's run() is `body`. */
function installManager(root, body) {
  const dir = path.join(root, 'node_modules', '@omega.js', 'manager');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: '@omega.js/manager', exports: { './cli': './cli.js' } }));
  fs.writeFileSync(path.join(dir, 'cli.js'), `module.exports = { run() { ${body} } };`);
}

/**
 * A targetless cwd with a fake @omega.js/manager installed above it: the fresh
 * brand-template clone after `npm i --save-dev @omega.js/manager`, where the
 * backend won npm's .bin/omega link because the manager depends on it.
 * @returns {{ workDir: string, marker: string }}
 */
function stageInstalledManager() {
  const scratch = mkTmp('omega-bin-mgr-');
  fs.mkdirSync(path.join(scratch, '.git'), { recursive: true }); // bound the walk
  const workDir = path.join(scratch, 'clone');
  fs.mkdirSync(workDir);

  const marker = path.join(scratch, 'marker.txt');
  installManager(scratch, `require('fs').writeFileSync(${JSON.stringify(marker)}, 'manager-dispatched');`);

  return { workDir, marker };
}

// ─── Contextless-verb guard ───────────────────────────────────────────

/**
 * A targetless cwd with the dispatcher wired to a host that only ANNOUNCES
 * itself — a real run in a child process, since the refusal exits the process.
 * @returns {{ workDir: string, invoke: (args: string[]) => object }}
 */
function stageTargetless() {
  const scratch = mkTmp('omega-bin-guard-');
  const workDir = path.join(scratch, 'work');
  fs.mkdirSync(workDir);
  const runner = path.join(scratch, 'runner.js'); // outside workDir — it must stay empty
  fs.writeFileSync(
    runner,
    `require(${JSON.stringify(path.join(__dirname, '..', '..', '..', 'src', 'omega-bin.js'))})`
      + `.main({ hostName: '@omega.js/desktop', hostRun: () => console.log('HOST-RAN') });`
  );

  return {
    workDir,
    invoke: (args) => runChild(process.execPath, [runner, ...args], { cwd: workDir }),
  };
}

// ─── A verb runs wherever one of its owners is; brand-wide verbs refuse below the root ───

const BIN = path.join(__dirname, '..', '..', '..', 'src', 'omega-bin.js');

// The suite each testing package of the staged monorepo holds, as typed at its root.
const BACKEND_SUITE = 'packages/backend/test/rules/notes.test.js';
const EXTENSION_SUITE = 'packages/extension/test/build/commands/dispatch.test.js';

/** Write a program in `scratch` that is the dispatcher, wired to a host that only announces itself. */
function writeRunner(scratch, hostName) {
  const runner = path.join(scratch, 'runner.js');
  fs.writeFileSync(runner, `require(${JSON.stringify(BIN)}).main({ hostName: ${JSON.stringify(hostName)}, hostRun: () => console.log('HOST-RAN') });`);
  return runner;
}

/** Run the dispatcher as a real process (a refusal exits it). */
function invokeBin({ scratch, hostName, cwd, args, env = {} }) {
  return runChild(process.execPath, [writeRunner(scratch, hostName), ...args], { cwd, env: { ...process.env, ...env } });
}

/**
 * A brand with one web target, and a deep dir inside it. Realpaths throughout:
 * the child's cwd resolves macOS's /var symlink, and the refusal prints that path.
 * @returns {{ scratch: string, brandRoot: string, targetDir: string, deep: string }}
 */
function stageBrandTarget() {
  const scratch = mkTmp('omega-bin-root-');
  const brandRoot = path.join(scratch, 'acme');
  const targetDir = path.join(brandRoot, 'targets', 'site');
  const deep = path.join(targetDir, 'src', 'pages');
  fs.mkdirSync(path.join(brandRoot, '.git'), { recursive: true });
  fs.mkdirSync(path.join(brandRoot, 'config'), { recursive: true });
  fs.mkdirSync(deep, { recursive: true });
  fs.writeFileSync(path.join(brandRoot, 'config', 'omega.json5'), '{ brand: { id: "acme" } }\n');
  fs.writeFileSync(path.join(targetDir, 'package.json'), JSON.stringify({ name: 'acme-site', devDependencies: { '@omega.js/web': '*' } }));
  return { scratch, brandRoot, targetDir, deep };
}

/**
 * A monorepo checkout as the dispatcher sees it: a root named "omega" with a
 * packages/devkit workspace, three framework packages that ship the `omega` bin and
 * a `./cli` (extension devDepends on web, the shape that misread as a target), two
 * of them testing through that `./cli`, one suite each, and web on the kit's
 * runner, the manager, and a package with neither. Each CLI file writes its package's
 * name to the marker; run as a program, it adds how it was started to calls.log and
 * exits on the code in exit-code.txt, when the case wrote one.
 * @returns {{ root: string, marker: string }}
 */
function stageMonorepo() {
  const root = mkTmp('omega-bin-mono-');
  const marker = path.join(root, 'marker.txt');
  const asProgram = `
const fs = require('node:fs');
const path = require('node:path');
if (require.main === module) {
  module.exports.run();
  const root = ${JSON.stringify(root)};
  const call = { command: process.execPath, args: process.argv.slice(1), cwd: process.cwd(), envNames: Object.keys(process.env) };
  fs.appendFileSync(path.join(root, 'calls.log'), JSON.stringify(call) + '\\n');
  const exitCode = path.join(root, 'exit-code.txt');
  if (fs.existsSync(exitCode)) process.exitCode = Number(fs.readFileSync(exitCode, 'utf8'));
}
`;
  fs.mkdirSync(path.join(root, '.git'));
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'omega', workspaces: ['packages/*'] }));

  const write = (dirName, manifest) => {
    const dir = path.join(root, 'packages', dirName);
    fs.mkdirSync(path.join(dir, 'dist'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(manifest));
    fs.writeFileSync(
      path.join(dir, 'dist', 'cli-run.js'),
      `module.exports = { run() { require('fs').writeFileSync(${JSON.stringify(marker)}, ${JSON.stringify(manifest.name)}); } };\n${asProgram}`
    );
  };
  const framework = (name, deps = {}, test = 'node dist/cli-run.js test') => ({ name, bin: { omega: 'bin/omega' }, exports: { './cli': './dist/cli-run.js' }, scripts: { test }, devDependencies: deps });
  write('devkit', { name: '@omega.js/devkit' });
  write('backend', framework('@omega.js/backend'));
  write('extension', framework('@omega.js/extension', { '@omega.js/web': '*' }));
  write('web', framework('@omega.js/web', {}, 'workkit test test'));
  write('config', { name: '@omega.js/config' });
  // Ships the bin, but its CLI's `test` is the brand fan-out: never a monorepo pick
  write('manager', framework('@omega.js/manager'));
  for (const suite of [BACKEND_SUITE, EXTENSION_SUITE]) {
    fs.mkdirSync(path.dirname(path.join(root, suite)), { recursive: true });
    fs.writeFileSync(path.join(root, suite), "const { test } = require('node:test');\ntest('a case', () => {});\n");
  }
  return { root, marker };
}

/**
 * Run the dispatcher in process at <root>, each package's CLI file a real child.
 * @param {object} t - The case
 * @param {string} root - The monorepo root it runs in
 * @param {string[]} argv - What was typed after `omega`
 * @param {number} [status] - The exit code each child ends on
 * @returns {Promise<{code: number|undefined, calls: object[], errors: string}>} The dispatcher's answer, how each
 *   child was started (`command`, `args`, `cwd`, `envNames`), and the dispatcher's error lines
 */
async function dispatchAt(t, root, argv, status = 0) {
  const log = path.join(root, 'calls.log');
  fs.writeFileSync(log, '');
  fs.writeFileSync(path.join(root, 'exit-code.txt'), String(status));
  const errors = captureConsole(t, ['error']);
  const cwd0 = process.cwd();
  process.chdir(root);
  try {
    const code = await run({
      hostName: '@omega.js/web',
      hostRun: () => { throw new Error('the host never runs at the monorepo root'); },
      argv,
    });
    const calls = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
    return { code, calls, errors: errors.join('\n') };
  } finally {
    process.chdir(cwd0);
  }
}

/** Lay `fields` over the package.json in `dir`. */
function editManifest(dir, fields) {
  const file = path.join(dir, 'package.json');
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), ...fields }));
}

/**
 * This PATH with no `npu` on it, so an install is npm's own: npu asks its firewall's cloud first.
 * @returns {string} The PATH as it is, or with each folder that holds npu swapped for one of node and npm alone
 */
function pathWithoutNpu() {
  const folders = process.env.PATH.split(path.delimiter);
  const kept = folders.filter((folder) => !fs.existsSync(path.join(folder, 'npu')));
  if (kept.length === folders.length) return process.env.PATH;
  const bin = mkTmp('omega-bin-npm-');
  fs.symlinkSync(process.execPath, path.join(bin, 'node'));
  fs.symlinkSync(commandOnPath('npm'), path.join(bin, 'npm'));
  return [bin, ...kept].join(path.delimiter);
}

/**
 * Start `omega update` at a staged monorepo's root, where each of `names` declares an outdated `<name>-dep`
 * and the registry lists its newer version with no tarball behind it, so an install of one fails.
 * @param {object} t - The case
 * @param {string[]} names - Package folders, or `root` for the root's own manifest
 * @param {string[]} args - What was typed after `omega update`
 * @param {string} [bin] - A folder of programs its PATH finds first
 * @returns {Promise<{update: object, reported: function(): string[], asked: string[]}>} The started run; `reported()`,
 *   the names whose row printed so far, in order; `asked`, the paths the registry was asked for
 */
async function startUpdateAt(t, names, args, bin) {
  const { root } = stageMonorepo();
  const registry = await startRegistry(Object.fromEntries(names.map((name) => [
    `${name}-dep`, { latest: '1.1.0', versions: ['1.0.0', '1.1.0'], time: { '1.0.0': day(90), '1.1.0': day(30) } },
  ])));
  t.after(registry.close);
  for (const name of names) {
    editManifest(name === 'root' ? root : path.join(root, 'packages', name), { dependencies: { [`${name}-dep`]: '^1.0.0' } });
  }
  // Never a sync run: the registry it reads is in this process
  const update = start(process.execPath, [writeRunner(root, '@omega.js/web'), 'update', ...args], {
    cwd: root,
    env: { ...npmEnv(registry), PATH: [bin, pathWithoutNpu()].filter(Boolean).join(path.delimiter) },
  });
  const reported = () => [...update.output().matchAll(/(\w+)-dep\s+prod\b/g)].map(([, name]) => name);
  return { update, reported, asked: registry.requests };
}

/** That run to its end: its `status`, its whole `output`, and what it `reported` and `asked`. */
async function updateAt(t, names, args, bin) {
  const { update, reported, asked } = await startUpdateAt(t, names, args, bin);
  const { status } = await update.done;
  return { status, output: update.output(), reported: reported(), asked };
}

// The signing box's verbs with NO target context: a box is a machine, not a
// project, so `omega runner` / `omega sign-windows` run from any directory
// through @omega.js/desktop — the host when it is desktop, else desktop
// resolved from the cwd, else a refusal naming the install.
function stageBox({ hostName, installDesktop }) {
  const scratch = mkTmp('omega-bin-box-');
  const workDir = path.join(scratch, 'work');
  fs.mkdirSync(workDir);
  const marker = path.join(scratch, 'marker.txt');
  if (installDesktop) {
    const fwDir = path.join(scratch, 'node_modules', '@omega.js', 'desktop');
    fs.mkdirSync(fwDir, { recursive: true });
    fs.writeFileSync(path.join(fwDir, 'package.json'), JSON.stringify({ name: '@omega.js/desktop', exports: { './cli': './cli.js' } }));
    fs.writeFileSync(path.join(fwDir, 'cli.js'), `module.exports = { run() { require('fs').writeFileSync(${JSON.stringify(marker)}, 'desktop-dispatched'); } };`);
  }
  const runner = path.join(scratch, 'runner.js');
  fs.writeFileSync(
    runner,
    `require(${JSON.stringify(path.join(__dirname, '..', '..', '..', 'src', 'omega-bin.js'))})`
      + `.main({ hostName: ${JSON.stringify(hostName)}, hostRun: () => console.log('HOST-RAN') });`
  );
  return {
    workDir,
    marker,
    invoke: (args) => runChild(process.execPath, [runner, ...args], { cwd: workDir }),
  };
}

describe('omega-bin', () => {
  test('the dispatcher\'s frameworks are the target type rows\' frameworks: each one is a target, a package no row names is not', () => {
    // The dispatcher stays stdlib-only, so its framework list is a twin of the rows
    const { TARGET_TYPE_ROWS } = require('@omega.js/config/target-types');
    const scratch = mkTmp('omega-bin-rows-');
    const stage = (dir, framework) => {
      const targetDir = path.join(scratch, dir);
      fs.mkdirSync(path.join(targetDir, '.git'), { recursive: true }); // bound the walk
      fs.writeFileSync(path.join(targetDir, 'package.json'), JSON.stringify({ name: dir, devDependencies: { [framework]: '*' } }));
      return targetDir;
    };

    for (const row of TARGET_TYPE_ROWS.filter((entry) => entry.framework)) {
      const targetDir = stage(row.id, row.framework);
      assert.deepStrictEqual(findTarget(targetDir), { kind: 'framework', name: row.framework, dir: targetDir }, row.id);
    }
    for (const other of ['@omega.js/client', '@omega.js/mobile']) {
      assert.strictEqual(findTarget(stage(other.split('/')[1], other)), null, `${other} is no target framework`);
    }
    assert.strictEqual(MANAGER, '@omega.js/manager');
  });

  test('the verb table\'s twin of the target type rows matches config\'s rows: id, framework and walkRank, row for row', () => {
    const pick = (row) => ({ id: row.id, framework: row.framework, walkRank: row.walkRank });
    const twin = require('../../../src/verbs.js').TARGET_TYPE_TWIN;
    const rows = require('@omega.js/config/target-types').TARGET_TYPE_ROWS;

    assert.deepStrictEqual(twin.map(pick), rows.map(pick));
  });

  test('findTarget: web target via devDependency', () => {
    const hit = findTarget(path.join(BRAND, 'targets', 'site'));
    assert.deepStrictEqual(hit, { kind: 'framework', name: '@omega.js/web', dir: path.join(BRAND, 'targets', 'site') });
  });

  test('findTarget: backend target via target-root manifest (src/dist pillar — no functions/ peek)', () => {
    const hit = findTarget(path.join(BRAND, 'targets', 'backend-api'));
    assert.deepStrictEqual(hit, {
      kind: 'framework',
      name: '@omega.js/backend',
      dir: path.join(BRAND, 'targets', 'backend-api'),
    });
  });

  test('findTarget: inside functions/ walks up to the target root', () => {
    const hit = findTarget(path.join(BRAND, 'targets', 'backend-api', 'functions'));
    assert.strictEqual(hit.name, '@omega.js/backend');
    assert.strictEqual(hit.dir, path.join(BRAND, 'targets', 'backend-api'));
  });

  test('findTarget: a deep (even nonexistent) dir inside a target walks up to the target its refusal names', () => {
    const hit = findTarget(path.join(BRAND, 'targets', 'site', 'src', 'pages', 'deep'));
    assert.strictEqual(hit.name, '@omega.js/web');
  });

  test('findTarget: standalone project (desktop devDep)', () => {
    const hit = findTarget(path.join(FIXTURES, 'standalone-project'));
    assert.strictEqual(hit.name, '@omega.js/desktop');
  });

  test('findTarget: no framework anywhere up the chain → null', () => {
    const scratch = mkTmp('omega-bin-null-');
    assert.strictEqual(findTarget(scratch), null);
  });

  // ─── Brand-root detection ────────────────────────────────────────────
  test('findTarget: a brand root (config/omega.json5, no framework dep) → brand kind', () => {
    const hit = findTarget(path.join(DISPATCH, 'brand'));
    assert.deepStrictEqual(hit, { kind: 'brand', dir: path.join(DISPATCH, 'brand') });
  });

  test('findTarget: deep non-target dir inside a brand walks up to the brand root', () => {
    const hit = findTarget(path.join(DISPATCH, 'brand', 'config'));
    assert.deepStrictEqual(hit, { kind: 'brand', dir: path.join(DISPATCH, 'brand') });
  });

  test('findTarget: a target inside a brand still dispatches as the target (nearest context wins)', () => {
    const hit = findTarget(path.join(DISPATCH, 'brand', 'targets', 'site'));
    assert.deepStrictEqual(hit, {
      kind: 'framework',
      name: '@omega.js/web',
      dir: path.join(DISPATCH, 'brand', 'targets', 'site'),
    });
  });

  test('findTarget: a target-of-brand config with no framework dep is skipped, resolving the brand above', () => {
    const hit = findTarget(path.join(DISPATCH, 'brand', 'targets', 'rogue'));
    assert.deepStrictEqual(hit, { kind: 'brand', dir: path.join(DISPATCH, 'brand') });
  });

  test('findTarget: standalone consumer with BOTH framework dep and config → framework wins', () => {
    const hit = findTarget(path.join(DISPATCH, 'standalone-consumer'));
    assert.strictEqual(hit.kind, 'framework');
    assert.strictEqual(hit.name, '@omega.js/desktop');
  });

  test('isBrandRoot: true at a brand root, false for a target-of-brand config dir', () => {
    assert.strictEqual(isBrandRoot(path.join(DISPATCH, 'brand')), true);
    assert.strictEqual(isBrandRoot(path.join(DISPATCH, 'brand', 'targets', 'rogue')), false);
    assert.strictEqual(isBrandRoot(path.join(DISPATCH, 'brand', 'targets', 'site')), false);
  });

  test('findTarget: inside a staged backend\'s dist/ walks up to the target root', () => {
    const { targetDir, distDir } = makeStagedBackend();

    assert.deepStrictEqual(findTarget(distDir), {
      kind: 'framework',
      name: '@omega.js/backend',
      dir: targetDir,
    });
  });

  test('isBrandRoot: an TARGET_SUBDIR view (functions/, dist/) is never a brand root, config or not', () => {
    const { distDir } = makeStagedBackend();
    assert.strictEqual(isBrandRoot(distDir), false, 'a staged dist/ carries a composed config but is output, not a root');

    // functions/ — the pre-pillar runtime cwd, same rule (both live in TARGET_SUBDIRS)
    const scratch = mkTmp('omega-bin-functions-');
    fs.mkdirSync(path.join(scratch, 'functions', 'config'), { recursive: true });
    fs.writeFileSync(path.join(scratch, 'functions', 'config', 'omega.json5'), '{ brand: { id: "legacy" } }\n');
    assert.strictEqual(isBrandRoot(path.join(scratch, 'functions')), false);
  });

  test('TARGET_SUBDIRS: the stdlib twin mirrors @omega.js/config\'s canonical list', () => {
    // The dispatcher cannot REQUIRE @omega.js/config (it is vendored into every
    // framework dist), so the list is copied — this pins the copy to the
    // canonical one so the twin can never drift again.
    assert.deepStrictEqual(TARGET_SUBDIRS, require('@omega.js/config/load').TARGET_SUBDIRS);
  });

  // ─── Repo boundary ─────────────────────────────────────────────────────
  test('findTarget: the walk stops at the nearest .git — a context outside the repo is never adopted', () => {
    // Outer dir = a framework target; inner repo = an unconfigured project. An
    // unbounded walk would climb out of the repo and dispatch the outer target.
    const outer = mkTmp('omega-bin-gitbound-');
    fs.writeFileSync(
      path.join(outer, 'package.json'),
      JSON.stringify({ name: 'outer', dependencies: { '@omega.js/web': '*' } })
    );
    const repo = path.join(outer, 'repo');
    fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
    fs.mkdirSync(path.join(repo, 'src', 'deep'), { recursive: true });

    assert.strictEqual(findTarget(path.join(repo, 'src', 'deep')), null);
    assert.strictEqual(findTarget(repo), null);

    // The git root itself is still CHECKED before the walk stops
    fs.writeFileSync(
      path.join(repo, 'package.json'),
      JSON.stringify({ name: 'inner', devDependencies: { '@omega.js/desktop': '*' } })
    );
    assert.deepStrictEqual(findTarget(path.join(repo, 'src', 'deep')), {
      kind: 'framework',
      name: '@omega.js/desktop',
      dir: repo,
    });
  });

  // ─── run() dispatch ──────────────────────────────────────────────────────────
  test('run(): no target context and no manager installed falls back to the HOST CLI (bootstrap case, e.g. a verb in a fresh dir)', async (t) => {
    const scratch = mkTmp('omega-bin-boot-');
    const cwd0 = process.cwd();
    const notes = captureConsole(t, ['error']);
    let ran = 0;
    process.chdir(scratch);
    try {
      await run({ hostName: '@omega.js/web', hostRun: () => { ran += 1; } });
    } finally {
      process.chdir(cwd0);
    }
    assert.strictEqual(ran, 1);
    // The manager preference must not swallow this lane: with nothing
    // installed there is no manager CLI to hand over to.
    const note = notes.join('\n');
    assert.match(note, /no target context found from [\s\S]*running @omega\.js\/web/);
    assert.doesNotMatch(note, /running @omega\.js\/manager/);
  });

  test('run(): no target context dispatches to an INSTALLED manager, never the hoist-winner host', async (t) => {
    // The reported break: `npx omega onboard` in a fresh clone that had installed
    // only @omega.js/manager reached the BACKEND's CLI, which knows no such verb.
    const { workDir, marker } = stageInstalledManager();
    const cwd0 = process.cwd();
    const notes = captureConsole(t, ['error']);
    process.chdir(workDir);
    try {
      await run({
        hostName: '@omega.js/backend',
        hostRun: () => { throw new Error('must not run the backend'); },
        argv: ['onboard', '--id=notifly'],
      });
    } finally {
      process.chdir(cwd0);
    }

    assert.strictEqual(fs.readFileSync(marker, 'utf8'), 'manager-dispatched');
    const note = notes.join('\n');
    assert.match(note, /no target context found from .*: running @omega\.js\/manager/);
    assert.ok(note.includes(fs.realpathSync(workDir)), `the note names the cwd: ${note}`);
  });

  test('run(): an installed manager never rescues a REFUSED verb with no target context', async () => {
    // Order stands: the contextless-verb guard runs ahead of every dispatch, so a
    // mutating verb is still refused before the manager is even resolved.
    const { workDir, marker } = stageInstalledManager();
    const runner = path.join(path.dirname(workDir), 'runner.js');
    fs.writeFileSync(
      runner,
      `require(${JSON.stringify(path.join(__dirname, '..', '..', '..', 'src', 'omega-bin.js'))})`
        + `.main({ hostName: '@omega.js/backend', hostRun: () => console.log('HOST-RAN') });`
    );

    const out = runChild(process.execPath, [runner, 'deploy', '--yes'], { cwd: workDir });

    assert.strictEqual(out.status, 1);
    assert.strictEqual(out.stdout.includes('HOST-RAN'), false);
    assert.match(out.stderr, /refusing to run "deploy"/);
    assert.strictEqual(fs.existsSync(marker), false, 'the manager CLI never started');
  });

  test('run(): host match executes hostRun (no dispatch)', async () => {
    const cwd0 = process.cwd();
    let ran = 0;
    process.chdir(path.join(BRAND, 'targets', 'site'));
    try {
      await run({ hostName: '@omega.js/web', hostRun: () => { ran += 1; } });
    } finally {
      process.chdir(cwd0);
    }
    assert.strictEqual(ran, 1);
  });

  test('main(): the bin entry sets the exit code run() answers, and that answer is the whole verdict', () => {
    const scratch = mkTmp('omega-bin-main-');
    const exitOf = (hostRun) => {
      const runner = path.join(scratch, 'runner.js');
      fs.writeFileSync(runner, `require(${JSON.stringify(BIN)}).main({ hostName: '@omega.js/web', hostRun: ${hostRun} });`);
      return runChild(process.execPath, [runner], { cwd: scratch }).status;
    };
    assert.strictEqual(exitOf('async () => 5'), 5);
    assert.strictEqual(exitOf('async () => 0'), 0);
    assert.strictEqual(exitOf('async () => { process.exitCode = 4; return 0; }'), 0, 'a code set on the side never outlives the answer');
  });

  test('run(): cross-framework dispatch resolves the target\'s ./cli and calls run()', async () => {
    const scratch = mkTmp('omega-bin-x-');
    const targetDir = path.join(scratch, 'targets', 'site');
    fs.mkdirSync(targetDir, { recursive: true });
    fs.writeFileSync(
      path.join(targetDir, 'package.json'),
      JSON.stringify({ name: 'site', dependencies: { '@omega.js/web': '*' } })
    );

    // Fake installed framework, hoisted to the scratch root (resolution walks up).
    const fwDir = path.join(scratch, 'node_modules', '@omega.js', 'web');
    fs.mkdirSync(fwDir, { recursive: true });
    fs.writeFileSync(
      path.join(fwDir, 'package.json'),
      JSON.stringify({ name: '@omega.js/web', exports: { './cli': './cli.js' } })
    );
    const marker = path.join(scratch, 'marker.txt');
    fs.writeFileSync(
      path.join(fwDir, 'cli.js'),
      `module.exports = { run() { require('fs').writeFileSync(${JSON.stringify(marker)}, 'dispatched'); } };`
    );

    const cwd0 = process.cwd();
    process.chdir(targetDir);
    try {
      await run({
        hostName: '@omega.js/desktop',
        hostRun: () => { throw new Error('hostRun must not fire on cross-dispatch'); },
      });
    } finally {
      process.chdir(cwd0);
    }
    assert.strictEqual(fs.readFileSync(marker, 'utf8'), 'dispatched');
  });

  test('run(): a brand-SHAPED dir with no manager installed falls back to the HOST CLI with a note', async (t) => {
    // A verb's ensureTarget scaffolds config/omega.json5 into a STANDALONE project before
    // the framework dep lands in its package.json — brand-shaped, but no manager to
    // dispatch to. The dispatcher must not dead-end there.
    const scratch = mkTmp('omega-bin-nomgr-');
    const targetDir = path.join(scratch, 'fresh-target');
    fs.mkdirSync(path.join(targetDir, 'config'), { recursive: true });
    fs.mkdirSync(path.join(targetDir, '.git'), { recursive: true }); // bound the walk inside the scratch
    fs.writeFileSync(
      path.join(targetDir, 'package.json'),
      JSON.stringify({ name: 'fresh-target', dependencies: {} })
    );
    fs.writeFileSync(path.join(targetDir, 'config', 'omega.json5'), '{ brand: { id: "fresh-target" } }\n');

    const cwd0 = process.cwd();
    const notes = captureConsole(t, ['error']);
    let ran = 0;
    process.chdir(targetDir);
    try {
      await run({ hostName: '@omega.js/web', hostRun: () => { ran += 1; } });
    } finally {
      process.chdir(cwd0);
    }

    assert.strictEqual(ran, 1);
    const note = notes.join('\n');
    assert.match(note, /@omega\.js\/manager is not installed/);
    assert.match(note, /running @omega\.js\/web/);
    assert.ok(note.includes(targetDir), `note names the brand-shaped dir: ${note}`);
  });

  test('run(): the MANAGER host in a brand-shaped dir never says to install what it is running', async (t) => {
    // The fresh brand-template clone: brand-shaped, nothing installed, and the
    // host IS the manager. "Install @omega.js/manager" would name the thing
    // about to run — that wording is for framework hosts only.
    const scratch = mkTmp('omega-bin-mgrhost-');
    const cloneDir = path.join(scratch, 'clone');
    fs.mkdirSync(path.join(cloneDir, 'config'), { recursive: true });
    fs.mkdirSync(path.join(cloneDir, '.git'), { recursive: true }); // bound the walk inside the scratch
    fs.writeFileSync(
      path.join(cloneDir, 'package.json'),
      JSON.stringify({ name: 'clone', dependencies: {} })
    );
    fs.writeFileSync(path.join(cloneDir, 'config', 'omega.json5'), '{ brand: { id: "clone" } }\n');

    const cwd0 = process.cwd();
    const notes = captureConsole(t, ['error']);
    let ran = 0;
    process.chdir(cloneDir);
    try {
      await run({ hostName: '@omega.js/manager', hostRun: () => { ran += 1; } });
    } finally {
      process.chdir(cwd0);
    }

    assert.strictEqual(ran, 1);
    const note = notes.join('\n');
    assert.doesNotMatch(note, /is not installed/, `the self-contradicting wording must not fire for the manager host: ${note}`);
    assert.match(note, /running the bundled @omega\.js\/manager/);
    assert.ok(note.includes(cloneDir), `note names the brand-shaped dir: ${note}`);
  });

  test('run(): an unresolvable CROSS-FRAMEWORK target still hard-fails (never falls back to the wrong CLI)', () => {
    // The brand fallback must not soften this branch: the target names a
    // DIFFERENT framework, so running the host's CLI would run the wrong tool.
    // Real execution in a child process — this path calls process.exit(1).
    const scratch = mkTmp('omega-bin-xfail-');
    const targetDir = path.join(scratch, 'site');
    fs.mkdirSync(targetDir, { recursive: true });
    fs.writeFileSync(
      path.join(targetDir, 'package.json'),
      JSON.stringify({ name: 'site', dependencies: { '@omega.js/web': '*' } })
    );
    const runner = path.join(scratch, 'runner.js');
    fs.writeFileSync(
      runner,
      `require(${JSON.stringify(path.join(__dirname, '..', '..', '..', 'src', 'omega-bin.js'))})`
        + `.main({ hostName: '@omega.js/desktop', hostRun: () => console.log('HOST-RAN') });`
    );

    const out = runChild(process.execPath, [runner], { cwd: targetDir });
    assert.strictEqual(out.status, 1);
    assert.strictEqual(out.stdout.includes('HOST-RAN'), false);
    assert.match(out.stderr, /could not resolve '@omega\.js\/web\/cli'/);
  });

  test('run(): a MUTATING verb with no target context is REFUSED, and writes nothing', () => {
    // The accident: `omega deploy --yes` outside any target fell back to the
    // hoist-winner CLI, whose deploy scaffolded a whole target into the cwd.
    const { workDir, invoke } = stageTargetless();
    const out = invoke(['deploy', '--yes']);

    assert.strictEqual(out.status, 1);
    assert.strictEqual(out.stdout.includes('HOST-RAN'), false, 'the host CLI must never start');
    assert.match(out.stderr, /refusing to run "deploy"/);
    assert.ok(out.stderr.includes(workDir), `the refusal names the cwd: ${out.stderr}`);
    assert.match(out.stderr, /Nothing was scaffolded/);
    assert.deepStrictEqual(fs.readdirSync(workDir), [], 'the cwd is untouched');
  });

  test('run(): the refusal lists every verb that still runs, onboard aliases included', () => {
    // The message named onboard/help/version/cwd/logs while the allowlist also
    // carried `create` and `new` — a reader following it typed the one spelling
    // it mentioned and never learned the other two work.
    const { invoke } = stageTargetless();
    const out = invoke(['deploy']);

    assert.deepStrictEqual(['onboard (create, new)', 'help', 'version', 'cwd', 'logs', 'status'].filter((verb) => !(out.stderr.match(/only (.+) run/) || ['', ''])[1].includes(verb)), [], out.stderr);
  });

  test('run(): every mutating verb spelling is refused — positional and flag-style alias', () => {
    const { invoke } = stageTargetless();
    for (const args of [['build'], ['package'], ['test'], ['install', 'local'], ['--deploy'], ['-b'], ['update']]) {
      const out = invoke(args);
      assert.strictEqual(out.status, 1, `${args.join(' ')} must be refused: ${out.stderr}`);
      assert.strictEqual(out.stdout.includes('HOST-RAN'), false);
    }
  });

  test('run(): the bootstrap and read-only verbs still dispatch with no target context', () => {
    const { invoke } = stageTargetless();
    for (const args of [[], ['onboard'], ['new'], ['status'], ['help'], ['--help'], ['deploy', '--help'], ['version'], ['-v'], ['cwd'], ['logs']]) {
      const out = invoke(args);
      assert.strictEqual(out.status, 0, `${args.join(' ') || '(bare)'} must still run: ${describeRun(out)}`);
      assert.ok(out.stdout.includes('HOST-RAN'), `${args.join(' ') || '(bare)'} reaches the host CLI`);
    }
  });

  test('run(): brand root dispatches to @omega.js/manager\'s ./cli', async () => {
    const scratch = mkTmp('omega-bin-brand-');
    const brandRoot = path.join(scratch, 'my-brand');
    fs.mkdirSync(path.join(brandRoot, 'config'), { recursive: true });
    fs.writeFileSync(path.join(brandRoot, 'package.json'), JSON.stringify({ name: 'my-brand', private: true, workspaces: ['targets/*'] }));
    fs.writeFileSync(path.join(brandRoot, 'config', 'omega.json5'), '{ brand: { id: "my-brand" } }\n');

    // Fake installed manager at the brand root (resolution walks up from there).
    const marker = path.join(scratch, 'marker.txt');
    installManager(brandRoot, `require('fs').writeFileSync(${JSON.stringify(marker)}, 'brand-dispatched');`);

    const cwd0 = process.cwd();
    process.chdir(brandRoot);
    try {
      await run({
        hostName: '@omega.js/web',
        hostRun: () => { throw new Error('hostRun must not fire at a brand root'); },
        argv: ['build'],
      });
      assert.strictEqual(process.env.OMEGA_ROOT_DISPATCH, undefined, 'an accepted root run sets no env marker for its children');
    } finally {
      process.chdir(cwd0);
    }
    assert.strictEqual(fs.readFileSync(marker, 'utf8'), 'brand-dispatched');
  });

  test('run(): a verb only the manager owns that needs no brand runs the manager inside a target, and exits 1 naming the install with none', () => {
    const { scratch, brandRoot, targetDir } = stageBrandTarget();
    const none = invokeBin({ scratch, hostName: '@omega.js/web', cwd: targetDir, args: ['status'] });
    assert.ok(none.status === 1 && !none.stdout.includes('HOST-RAN') && /@omega\.js\/manager/.test(none.stderr) && /project root/.test(none.stderr), `no manager: ${describeRun(none)}\n${none.stdout}`);
    installManager(brandRoot, "console.log('MANAGER-RAN');");
    for (const args of [['status'], ['status', '--json'], ['onboard', '--id=acme']]) {
      const out = invokeBin({ scratch, hostName: '@omega.js/web', cwd: targetDir, args });
      assert.ok(out.status === 0 && out.stdout.includes('MANAGER-RAN') && !out.stdout.includes('HOST-RAN'), `${args.join(' ')} in a target: ${describeRun(out)}\n${out.stdout}`);
    }
  });

  test('run(): a verb the target\'s framework owns runs in place, in the target dir and deep inside it', () => {
    const { scratch, targetDir, deep } = stageBrandTarget();
    for (const cwd of [targetDir, deep]) {
      for (const verb of ['test', 'build', 'dev']) {
        const out = invokeBin({ scratch, hostName: '@omega.js/web', cwd, args: [verb, '--dry-run'] });
        assert.strictEqual(out.status, 0, `${verb} in ${cwd}: ${describeRun(out)}`);
        assert.ok(out.stdout.includes('HOST-RAN'), `${verb} ran the target framework's CLI in ${cwd}`);
        assert.strictEqual(out.stderr.includes('refusing'), false, out.stderr);
      }
    }
  });

  test('run(): ownership reads every row a token selects: `serve` runs in a web target (dev\'s alias) and in a backend target (its own verb)', () => {
    const { scratch, targetDir } = stageBrandTarget();
    const web = invokeBin({ scratch, hostName: '@omega.js/web', cwd: targetDir, args: ['serve'] });
    assert.strictEqual(web.status, 0, describeRun(web));
    assert.ok(web.stdout.includes('HOST-RAN'));

    const backendDir = path.join(path.dirname(targetDir), 'api');
    fs.mkdirSync(backendDir);
    fs.writeFileSync(path.join(backendDir, 'package.json'), JSON.stringify({ name: 'acme-api', dependencies: { '@omega.js/backend': '*' } }));
    const backend = invokeBin({ scratch, hostName: '@omega.js/backend', cwd: backendDir, args: ['serve'] });
    assert.strictEqual(backend.status, 0, describeRun(backend));
    assert.ok(backend.stdout.includes('HOST-RAN'));

    const desktopDir = path.join(path.dirname(targetDir), 'app');
    fs.mkdirSync(desktopDir);
    fs.writeFileSync(path.join(desktopDir, 'package.json'), JSON.stringify({ name: 'acme-app', dependencies: { '@omega.js/desktop': '*' } }));
    const desktop = invokeBin({ scratch, hostName: '@omega.js/desktop', cwd: desktopDir, args: ['serve'] });
    assert.strictEqual(desktop.status, 0, describeRun(desktop));
    assert.ok(desktop.stdout.includes('HOST-RAN'), '`serve` is dev\'s alias, and desktop owns dev');
  });

  test('run(): `dev` runs in place in a backend, desktop and extension target, and the brand root hands it to the manager', () => {
    const { scratch, brandRoot, targetDir } = stageBrandTarget();
    for (const [dir, framework] of [['api', 'backend'], ['app', 'desktop'], ['ext', 'extension']]) {
      const cwd = path.join(path.dirname(targetDir), dir);
      fs.mkdirSync(cwd);
      fs.writeFileSync(path.join(cwd, 'package.json'), JSON.stringify({ name: `acme-${dir}`, devDependencies: { [`@omega.js/${framework}`]: '*' } }));
      const out = invokeBin({ scratch, hostName: `@omega.js/${framework}`, cwd, args: ['dev'] });
      assert.strictEqual(out.status, 0, `${framework}: ${describeRun(out)}`);
      assert.ok(out.stdout.includes('HOST-RAN'), `${framework} ran its own dev in place`);
    }

    installManager(brandRoot, "console.log('MANAGER-RAN');");
    const root = invokeBin({ scratch, hostName: '@omega.js/backend', cwd: brandRoot, args: ['dev'] });
    assert.strictEqual(root.status, 0, describeRun(root));
    assert.ok(root.stdout.includes('MANAGER-RAN'), root.stdout);
    assert.strictEqual(root.stdout.includes('HOST-RAN'), false, 'the brand root runs the manager, never the host framework');
  });

  test('run(): a brand-wide verb inside a target refuses and prints the brand-root form, no picker', () => {
    const { scratch, brandRoot, targetDir, deep } = stageBrandTarget();
    for (const cwd of [targetDir, deep]) {
      for (const verb of ['install', 'manage', 'migrate']) {
        const out = invokeBin({ scratch, hostName: '@omega.js/web', cwd, args: [verb, 'local'] });
        assert.strictEqual(out.status, 1, `${verb} in ${cwd} must refuse: ${out.stdout}`);
        assert.strictEqual(out.stdout.includes('HOST-RAN'), false, 'the target CLI never started');
        assert.match(out.stderr, /this verb runs at the brand root/);
        assert.ok(out.stderr.includes(`Run: cd ${brandRoot} && npx omega ${verb} local`), out.stderr);
        assert.strictEqual(out.stderr.includes('--target='), false, `a brand-wide verb picks no target: ${out.stderr}`);
      }
    }
  });

  test('run(): a verb the target\'s framework does not own refuses with the brand-root form and its picker', () => {
    const { scratch, brandRoot, deep } = stageBrandTarget();
    const out = invokeBin({ scratch, hostName: '@omega.js/web', cwd: deep, args: ['package', '--quick'] });

    assert.strictEqual(out.status, 1);
    assert.strictEqual(out.stdout.includes('HOST-RAN'), false);
    assert.ok(out.stderr.includes(`cd ${brandRoot} && npx omega package --target=site --quick`), out.stderr);
  });

  test('run(): a brand subfolder that is no framework target still refuses every verb', () => {
    const { scratch, brandRoot } = stageBrandTarget();
    const docs = path.join(brandRoot, 'docs');
    fs.mkdirSync(docs);
    const out = invokeBin({ scratch, hostName: '@omega.js/web', cwd: docs, args: ['build'] });

    assert.strictEqual(out.status, 1);
    assert.ok(out.stderr.includes(`cd ${brandRoot} && npx omega build`), out.stderr);
  });

  test('run(): framework source is never a target: a verb the monorepo root runs refuses below it with the root form', () => {
    const { root, marker } = stageMonorepo();
    const deep = path.join(root, 'packages', 'extension', 'test');
    const docs = path.join(root, 'docs');
    fs.mkdirSync(docs);

    // Each refusal prints the one form the monorepo root accepts for that verb, a typed path spelled from there
    const forms = [
      [deep, ['test', 'build/commands/dispatch.test.js'], /packages\/extension\/test\/build\/commands\/dispatch\.test\.js/],
      [deep, ['update'], /&& npx omega update --target=extension$/],
      // Inside no package there is none to pick
      [docs, ['update'], /&& npx omega update$/],
    ];
    for (const [cwd, args, form] of forms) {
      const out = invokeBin({ scratch: root, hostName: '@omega.js/web', cwd, args });
      assert.strictEqual(out.status, 1, `${args[0]} must refuse: ${out.stdout}`);
      assert.strictEqual(fs.existsSync(marker), false, `${args[0]}: no package CLI started`);
      assert.match(out.stderr, /this verb runs at the monorepo root/);
      const command = out.stderr.split('\n').find((line) => line.includes(`Run: cd ${root} && `));
      assert.ok(command !== undefined && form.test(command), out.stderr);
    }
  });

  test('run(): through npx, which starts the bin at the package\'s root, a refusal spells the path from the folder it was typed in', () => {
    const { root } = stageMonorepo();
    const extension = path.join(root, 'packages', 'extension');
    const typed = path.join(extension, 'test', 'build');
    const out = invokeBin({ scratch: root, hostName: '@omega.js/web', cwd: extension, args: ['test', 'commands/dispatch.test.js'], env: { npm_command: 'exec', INIT_CWD: typed } });

    assert.strictEqual(out.status, 1, describeRun(out));
    assert.ok(out.stderr.includes(`refusing to run "test" in ${typed}:`), out.stderr);
    assert.ok(out.stderr.includes(`Run: cd ${root} && npx omega test --target=extension ${EXTENSION_SUITE}`), out.stderr);
  });

  test('run(): a verb that is no package\'s script refuses at the monorepo root and inside a package, naming no command', () => {
    const { root, marker } = stageMonorepo();
    const at = (...parts) => path.join(root, 'packages', ...parts);
    const refusals = [
      [root, ['build'], 'omega: the monorepo root runs only `npx omega test` and `npx omega update`; "build" runs in a brand or a project.'],
      // A verb the package's framework answers, one it does not, and one the manager alone does
      ...[[at('extension', 'test'), ['build', '--dry-run']], [at('extension'), ['package', '--quick']], [at('manager'), ['manage']]].map(([cwd, args]) => (
        [cwd, args, `omega: refusing to run "${args[0]}" in ${cwd}: framework source is never a target; "${args[0]}" runs in a brand or a project.`]
      )),
    ];
    for (const [cwd, args, line] of refusals) {
      const out = invokeBin({ scratch: root, hostName: '@omega.js/web', cwd, args });
      assert.strictEqual(out.status, 1, `${args[0]} must refuse: ${out.stdout}`);
      assert.strictEqual(fs.existsSync(marker), false, `${args[0]}: no package CLI started`);
      assert.ok(out.stderr.includes(line), out.stderr);
      assert.doesNotMatch(out.stderr, /npm run/);
    }
  });

  test('run(): `dev` inside a package refuses with the root\'s npm start', () => {
    const { root } = stageMonorepo();
    const dev = invokeBin({ scratch: root, hostName: '@omega.js/web', cwd: path.join(root, 'packages', 'manager'), args: ['dev'] });

    assert.strictEqual(dev.status, 1);
    assert.ok(dev.stderr.includes(`Run: cd ${root} && npm start`), dev.stderr);
  });

  test('run(): a package that owns no verb refuses every one', () => {
    const { root, marker } = stageMonorepo();
    const out = invokeBin({ scratch: root, hostName: '@omega.js/web', cwd: path.join(root, 'packages', 'devkit'), args: ['test'] });

    assert.strictEqual(out.status, 1);
    assert.strictEqual(fs.existsSync(marker), false);
    // devkit is no framework pick, so its suite is its own workspace's npm test
    assert.ok(out.stderr.includes(`Run: cd ${root} && npm test --workspace packages/devkit`), out.stderr);
  });

  test('run(): a contextless verb and a box verb run from a subfolder', () => {
    const { scratch, deep } = stageBrandTarget();
    const version = invokeBin({ scratch, hostName: '@omega.js/web', cwd: deep, args: ['version'] });
    assert.strictEqual(version.status, 0, describeRun(version));
    assert.ok(version.stdout.includes('HOST-RAN'), 'version ran inside the target subfolder');

    const { root } = stageMonorepo();
    const inside = path.join(root, 'packages', 'web', 'src');
    fs.mkdirSync(inside, { recursive: true });
    const box = invokeBin({ scratch: root, hostName: '@omega.js/desktop', cwd: inside, args: ['runner', 'status'] });
    assert.strictEqual(box.status, 0, describeRun(box));
    assert.ok(box.stdout.includes('HOST-RAN'), 'the box verb reached desktop from inside a package');
  });

  test('findTarget: the monorepo root answers kind monorepo, and a package inside it names that package', () => {
    const { root } = stageMonorepo();
    assert.deepStrictEqual(findTarget(root), { kind: 'monorepo', dir: root });

    // Identity beats dependency: extension devDepends on web, and is still no web target
    assert.deepStrictEqual(findTarget(path.join(root, 'packages', 'extension', 'test')), {
      kind: 'monorepo',
      dir: root,
      package: { name: '@omega.js/extension', dir: path.join(root, 'packages', 'extension') },
    });

    const real = path.join(__dirname, '..', '..', '..', '..', '..');
    assert.deepStrictEqual(findTarget(real), { kind: 'monorepo', dir: path.resolve(real) }, 'this checkout is one');
  });

  test('run(): monorepo `test --target=` spawns each picked package\'s CLI file in its dir, in registry order', async (t) => {
    const { root } = stageMonorepo();
    const { calls } = await dispatchAt(t, root, ['test', '--target=extension,backend']);

    assert.deepStrictEqual(calls.map((call) => call.args), [
      [path.join(root, 'packages', 'backend', 'dist', 'cli-run.js'), 'test'],
      [path.join(root, 'packages', 'extension', 'dist', 'cli-run.js'), 'test'],
    ], 'backend before extension (the registry order), each through its own CLI file, never the dispatcher');
    assert.strictEqual(calls[0].command, process.execPath);
    assert.strictEqual(calls[0].cwd, path.join(root, 'packages', 'backend'));
    assert.deepStrictEqual(Object.keys(process.env).filter((name) => !calls[0].envNames.includes(name)), [], 'the child inherits this process env');
    assert.strictEqual(calls[0].envNames.includes('OMEGA_ROOT_DISPATCH'), false, 'no env marker rides into the children');
  });

  test('run(): a path typed at the monorepo root picks its package, which is handed the path from its own folder', async (t) => {
    const { root } = stageMonorepo();
    const cli = (name) => path.join(root, 'packages', name, 'dist', 'cli-run.js');

    const one = await dispatchAt(t, root, ['test', 'packages/backend/test/rules']);
    assert.deepStrictEqual(one.calls.map((call) => [call.cwd, ...call.args]), [[path.join(root, 'packages', 'backend'), cli('backend'), 'test', 'test/rules']], one.errors);

    const two = await dispatchAt(t, root, ['test', EXTENSION_SUITE, BACKEND_SUITE]);
    assert.deepStrictEqual(two.calls.map((call) => call.args), [[cli('backend'), 'test', 'test/rules/notes.test.js'], [cli('extension'), 'test', 'test/build/commands/dispatch.test.js']], two.errors);
  });

  test('run(): a path holding packages the monorepo root does not run names each that holds a suite with the command that runs it, and a narrower one names none', async (t) => {
    const { root } = stageMonorepo();
    // Two that run through npm hold a suite, and config holds none.
    for (const name of ['web', 'manager']) {
      fs.mkdirSync(path.join(root, 'packages', name, 'test'));
      fs.writeFileSync(path.join(root, 'packages', name, 'test', 'own.test.js'), '');
    }
    const named = (errors) => [...errors.matchAll(/npm test --workspace packages\/(\w+)/g)].map((found) => found[1]).sort();

    const whole = await dispatchAt(t, root, ['test', 'packages']);
    assert.strictEqual(whole.code, 0, whole.errors);
    assert.deepStrictEqual(named(whole.errors), ['manager', 'web'], whole.errors);
    assert.deepStrictEqual(whole.calls.map((call) => path.basename(call.cwd)), ['backend', 'extension']);

    for (const args of [['packages/backend/test/rules'], ['--target=backend']]) {
      const { errors } = await dispatchAt(t, root, ['test', ...args]);
      assert.deepStrictEqual(named(errors), [], `${args}\n${errors}`);
    }
  });

  test('run(): a path into a package the monorepo root does not run refuses with that package\'s own command, the path spelled for it', async (t) => {
    const { root } = stageMonorepo();
    fs.mkdirSync(path.join(root, 'packages', 'manager', 'test'));
    fs.writeFileSync(path.join(root, 'packages', 'manager', 'test', 'own.test.js'), '');
    const { code, calls, errors } = await dispatchAt(t, root, ['test', 'packages/manager/test/own.test.js', BACKEND_SUITE]);

    assert.strictEqual(code, 1, errors);
    assert.ok(errors.includes('npm test --workspace packages/manager -- test/own.test.js'), errors);
    assert.deepStrictEqual(calls, [], 'nothing starts, the path that would run included');
  });

  test('run(): a path that picks no test file at the monorepo root answers 1 naming it, with the right path when a package\'s test/ holds it, and nothing starts', async (t) => {
    const { root } = stageMonorepo();
    const misses = [
      [['nope.test.js'], 'No test file matches "nope.test.js".'],
      [['test/rules'], 'No test file matches "test/rules". Did you mean "packages/backend/test/rules"?'],
      [['--target=extension', BACKEND_SUITE], `No test file matches "${BACKEND_SUITE}".`],
    ];

    for (const [args, line] of misses) {
      const { code, calls, errors } = await dispatchAt(t, root, ['test', ...args]);
      assert.strictEqual(code, 1, `${args.join(' ')}\n${errors}`);
      assert.ok(errors.split('\n').some((each) => each.endsWith(line)), `${args.join(' ')}\n${errors}`);
      assert.deepStrictEqual(calls, [], args.join(' '));
    }
  });

  test('run(): the monorepo root really runs the picked package\'s own CLI, which the in-package refusal never sees', () => {
    const { root, marker } = stageMonorepo();
    const out = invokeBin({ scratch: root, hostName: '@omega.js/web', cwd: root, args: ['test', '--target=extension'] });

    assert.strictEqual(out.status, 0, describeRun(out));
    assert.strictEqual(out.stderr.includes('refusing'), false, out.stderr);
    assert.strictEqual(fs.readFileSync(marker, 'utf8'), '@omega.js/extension');
  });

  test('run(): the monorepo test stops at the first failing package with its exit code', async (t) => {
    const { root } = stageMonorepo();
    const before = process.exitCode;
    const { code, calls } = await dispatchAt(t, root, ['test', '--target', '@omega.js/backend,extension'], 7);

    assert.strictEqual(code, 7);
    assert.strictEqual(process.exitCode, before, 'run() answers the code; only the bin entry sets it');
    assert.strictEqual(calls.length, 1, 'extension never ran after backend failed');
  });

  test('run(): an unknown --target at the monorepo root refuses naming the known packages', () => {
    const { root } = stageMonorepo();
    const out = invokeBin({ scratch: root, hostName: '@omega.js/web', cwd: root, args: ['test', '--target=wbe'] });

    assert.strictEqual(out.status, 1);
    assert.match(out.stderr, /unknown --target "wbe": the monorepo's packages are backend, extension\. Nothing ran\./);
  });

  test('run(): a monorepo-root refusal answers exit code 1 in process and leaves the exit to the bin', async (t) => {
    const { root } = stageMonorepo();
    const before = process.exitCode;
    const { code, calls, errors } = await dispatchAt(t, root, ['test', '--target=wbe']);

    assert.strictEqual(code, 1);
    assert.strictEqual(process.exitCode, before, 'run() answers the code; only the bin entry sets it');
    assert.deepStrictEqual(calls, [], 'nothing spawns on a refusal');
    assert.match(errors, /unknown --target "wbe"/);
  });

  test('run(): a framework on the kit\'s runner is no pick: --target=web at the monorepo root refuses naming its npm test, and so does a verb inside it', () => {
    const { root, marker } = stageMonorepo();
    const form = 'npm test --workspace packages/web';

    for (const target of ['web', '@omega.js/web', 'backend,web']) {
      const out = invokeBin({ scratch: root, hostName: '@omega.js/web', cwd: root, args: ['test', `--target=${target}`] });
      assert.strictEqual(out.status, 1, describeRun(out));
      assert.ok(out.stderr.includes(`@omega.js/web's suite is ${form}, never --target=. Nothing ran.`), out.stderr);
      assert.strictEqual(fs.existsSync(marker), false, `${target}: no package CLI started`);
    }

    const inside = invokeBin({ scratch: root, hostName: '@omega.js/web', cwd: path.join(root, 'packages', 'web'), args: ['test'] });
    assert.strictEqual(inside.status, 1);
    assert.ok(inside.stderr.includes(`Run: cd ${root} && ${form}`), inside.stderr);
  });

  test('run(): no --target and no path at the monorepo root refuses and prints the picker', () => {
    const { root } = stageMonorepo();
    const out = invokeBin({ scratch: root, hostName: '@omega.js/web', cwd: root, args: ['test'] });

    assert.strictEqual(out.status, 1);
    assert.match(out.stderr, /npx omega test packages\/backend\/test/);
    assert.match(out.stderr, /--target=/);
    assert.match(out.stderr, /The packages are backend, extension; the whole battery is npm test/);
  });

  test('run(): a verb that is some package\'s own script refuses at the monorepo root naming the npm form that runs it', () => {
    const { root, marker } = stageMonorepo();
    editManifest(path.join(root, 'packages', 'web'), { scripts: { prepare: 'node build.js' } });
    const prepare = invokeBin({ scratch: root, hostName: '@omega.js/web', cwd: root, args: ['prepare'] });
    assert.strictEqual(prepare.status, 1);
    assert.match(prepare.stderr, /npm run prepare --workspaces --if-present/);

    const dev = invokeBin({ scratch: root, hostName: '@omega.js/web', cwd: root, args: ['dev'] });
    assert.strictEqual(dev.status, 1);
    assert.match(dev.stderr, /run the root npm script: npm start/);
    assert.strictEqual(fs.existsSync(marker), false);
  });

  // ─── `omega update` at the monorepo root ─────────────────────────────────────
  test('run(): `update --dry-run` at the monorepo root reports every package, then the root, and installs nothing', async (t) => {
    const { status, reported, asked, output } = await updateAt(t, ['config', 'extension', 'root'], ['--dry-run']);

    assert.strictEqual(status, 0, output);
    assert.deepStrictEqual(reported.slice(0, 2).sort(), ['config', 'extension'], output);
    assert.deepStrictEqual(reported.slice(2), ['root'], output);
    assert.deepStrictEqual(asked.filter((url) => url.includes('/-/')), [], 'no tarball was asked for');
  });

  test('run(): `update --target=` picks any package, by its folder or its full name, and skips the rest and the root', async (t) => {
    for (const target of ['config', '@omega.js/config']) {
      const { status, reported, output } = await updateAt(t, ['config', 'extension', 'root'], [`--target=${target}`, '--dry-run']);
      assert.strictEqual(status, 0, output);
      assert.deepStrictEqual(reported, ['config'], output);
    }
  });

  test('run(): `update` at the monorepo root asks npm what it holds once for all its packages, and under --force-fresh never', { skip: NO_RECORDED_TOOLS }, async (t) => {
    for (const [args, questions, held] of [[['--dry-run'], 1, 3], [['--dry-run', '--force-fresh'], 0, 0]]) {
      // Each newer version is 30 days old, so this npm takes none of them
      const { env: { PATH }, ran } = recordTools({ npm: { 'config get': { stdout: `npm-version=11.17.0\nbefore=${day(60)}\n` } } });
      const { status, reported, output } = await updateAt(t, ['config', 'extension', 'root'], args, PATH.split(path.delimiter)[0]);

      assert.strictEqual(status, 0, output);
      assert.strictEqual(reported.length, 3, output);
      assert.strictEqual(ran().length, questions, ran().join('\n'));
      assert.strictEqual([...output.matchAll(/-dep\s+prod\b.*QUARANTINED/g)].length, held, output);
    }
  });

  test('run(): an unknown `update --target=` refuses naming every package, before the registry is asked anything', async (t) => {
    const { status, asked, output } = await updateAt(t, ['config'], ['--target=nope', '--dry-run']);

    assert.strictEqual(status, 1, output);
    const [, packages] = /unknown --target "nope": the monorepo's packages are (.+)\. Nothing ran\./.exec(output) ?? assert.fail(output);
    assert.deepStrictEqual(packages.split(', ').sort(), ['backend', 'config', 'devkit', 'extension', 'manager', 'web']);
    assert.deepStrictEqual(asked, []);
  });

  test('run(): a package whose install fails never stops the ones after it, and the run answers 1', async (t) => {
    const { status, reported, output } = await updateAt(t, ['config', 'extension', 'root'], []);

    assert.strictEqual(status, 1, output);
    assert.deepStrictEqual(reported.toSorted(), ['config', 'extension', 'root'], output);
  });

  test('run(): a stop during one package\'s install ends the run on the signal\'s code, and the next package never starts', { skip: process.platform === 'win32' && 'no signal reaches a process on Windows' }, async (t) => {
    // No real install stays open until the stop lands, so this one does: the first names its
    // pid and never ends, and any later one ends at once.
    const bin = writeTree({
      npm: NPM_STAND_IN,
      'install.js': [
        "const fs = require('node:fs');",
        "const file = require('node:path').join(__dirname, 'npm.pid');",
        'if (fs.existsSync(file)) process.exit(0);',
        'setInterval(() => {}, 1000);',
        'fs.writeFileSync(file, String(process.pid));',
      ].join('\n'),
    }, 'omega-bin-held-npm-');
    fs.chmodSync(path.join(bin, 'npm'), 0o755);
    const pid = () => pidIn(path.join(bin, 'npm.pid'));
    const { update, reported } = await startUpdateAt(t, ['config', 'extension', 'root'], [], bin);
    t.after(async () => {
      if (pid() > 0 && alive(pid())) process.kill(pid(), 'SIGKILL');
      await update.end('SIGKILL');
    });
    await t.waitFor(() => assert.ok(pid() > 0, update.output()), { timeout: SPAWN_TIMEOUT, interval: 50 });

    update.child.kill('SIGTERM');
    const { status } = await update.done;

    assert.strictEqual(status, 143, update.output());
    assert.strictEqual(reported().length, 1, update.output());
  });

  test('run(): a dependency that is a package of the monorepo gets no lookup and no row', async (t) => {
    // The staged extension devDepends on `@omega.js/web`, its sibling
    const { status, asked, reported, output } = await updateAt(t, ['extension'], ['--target=extension', '--dry-run']);

    assert.strictEqual(status, 0, output);
    assert.deepStrictEqual(reported, ['extension'], output);
    assert.deepStrictEqual(asked, ['/extension-dep']);
    assert.ok(!output.includes('@omega.js/web'), output);
  });

  test('isBoxVerbArgv: a box verb answers to its bare token AND its -- flag spelling', () => {
    // The desktop CLI's alias table takes `--runner` and `--sign-windows`, so both
    // spellings reach the same command — and both must be recognised HERE, or the
    // flag form loads a project's .env cascade onto the box.
    for (const argv of [
      ['runner'], ['runner', 'status'], ['sign-windows', '--smoke'],
      ['--runner'], ['--runner', 'status'], ['--sign-windows'], ['--sign-windows', '--smoke'],
    ]) {
      assert.strictEqual(isBoxVerbArgv(argv), true, `${argv.join(' ')} is a box invocation`);
    }
    for (const argv of [[], ['build'], ['--deploy'], ['test', 'runner'], ['runner', '--help'], ['--runner', '--help']]) {
      assert.strictEqual(isBoxVerbArgv(argv), false, `${argv.join(' ') || '(bare)'} is not a box invocation`);
    }
  });

  test('run(): the signing-box verbs run with no target when desktop IS the host (a bare global install)', () => {
    const { workDir, invoke } = stageBox({ hostName: '@omega.js/desktop', installDesktop: false });
    for (const args of [['runner', 'status'], ['runner', 'install'], ['sign-windows', '--smoke'], ['--runner', 'status'], ['--sign-windows', '--smoke']]) {
      const out = invoke(args);
      assert.strictEqual(out.status, 0, `${args.join(' ')} must run: ${describeRun(out)}`);
      assert.ok(out.stdout.includes('HOST-RAN'), `${args.join(' ')} reaches desktop's CLI`);
    }
    assert.deepStrictEqual(fs.readdirSync(workDir), [], 'nothing was scaffolded into the cwd');
  });

  test('run(): the signing-box verbs dispatch to an installed desktop when another framework won the bin link', () => {
    const { workDir, marker, invoke } = stageBox({ hostName: '@omega.js/backend', installDesktop: true });
    const out = invoke(['runner', 'status']);
    assert.strictEqual(out.status, 0, describeRun(out));
    assert.strictEqual(out.stdout.includes('HOST-RAN'), false, 'the backend host must not run a desktop verb');
    assert.strictEqual(fs.readFileSync(marker, 'utf8'), 'desktop-dispatched');
    assert.match(out.stderr, /signing-box verb, running @omega\.js\/desktop/);
    assert.deepStrictEqual(fs.readdirSync(workDir), []);
  });

  test('run(): the signing-box verbs refuse, naming the install, when desktop is nowhere', () => {
    const { workDir, invoke } = stageBox({ hostName: '@omega.js/backend', installDesktop: false });
    const out = invoke(['sign-windows', '--smoke']);
    assert.strictEqual(out.status, 1);
    assert.strictEqual(out.stdout.includes('HOST-RAN'), false);
    assert.match(out.stderr, /npm i -g @omega\.js\/desktop/);
    assert.ok(out.stderr.includes(workDir), `the refusal names the cwd: ${out.stderr}`);
    assert.deepStrictEqual(fs.readdirSync(workDir), []);
  });
});
