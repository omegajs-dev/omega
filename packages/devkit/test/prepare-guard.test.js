// Unit + real-npm tests for tools/prepare-guard.js — the gate that stops a
// CONSUMER install from rebuilding a file:-linked monorepo package in place
// (#350), the install-path half of the read-only contract #281 established for
// build verbs.
//
// Real-execution only (no mocks): the decision cases feed the env npm actually
// exports (captured from npm 11.12.1), and the end-to-end cases run a REAL
// `npm install` (offline — every dependency is a local file: path) against a
// scratch monorepo, once WITHOUT the guard (the red baseline: npm rebuilds the
// linked package) and once with it. The rewire cases run the REAL
// prepare-package against a scratch package, which is what overwrites
// `scripts.prepare` on every build.

const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const guardPrepare = require('../tools/prepare-guard');
const { prepareDecision, rewire, GUARDED_PREPARE, UNGUARDED_PREPARE } = guardPrepare;
const local = require('../src/local');

const GUARD = path.join(__dirname, '..', 'tools', 'prepare-guard.js');

/** Fresh scratch dir (real path — macOS /var is a symlink), cleaned after the test. */
function makeScratch(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'omega-prepare-guard-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/**
 * Write a scratch monorepo (package.json named "omega" + a packages/devkit
 * workspace, which is what isMonorepoRoot recognizes) holding one buildable
 * package whose prepare calls the gate and then a stand-in build:
 * `node -e "require('<guard>')() && require('<build>')()"`. The build appends a
 * line to builds.log, so "did prepare run?" is a file read, and the `&&` makes
 * the gate's own decision visible without prepare-package in the way (the
 * shipped script calls `run()`, which is the gate plus prepare-package).
 * @param {string} root - Directory to write the monorepo into.
 * @param {object} [options]
 * @param {boolean} [options.guarded] - Wire the guard into the prepare script.
 * @param {boolean} [options.installed] - Give the root a node_modules dir (default true).
 * @returns {{root: string, packageDir: string, buildsLog: string}}
 */
function writeMonorepo(root, options = {}) {
  const { guarded = true, installed = true } = options;
  const packageDir = path.join(root, 'packages', 'widget');

  fs.mkdirSync(path.join(root, 'packages', 'devkit'), { recursive: true });
  fs.mkdirSync(packageDir, { recursive: true });
  // An INSTALLED checkout: the root node_modules is the guard's marker for
  // "there is something to build with" (the uninstalled case has its own test)
  if (installed) fs.mkdirSync(path.join(root, 'node_modules'), { recursive: true });
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({
    name: 'omega',
    version: '1.0.0',
    private: true,
    workspaces: ['packages/*'],
  }, null, 2));
  fs.writeFileSync(path.join(root, 'packages', 'devkit', 'package.json'), JSON.stringify({
    name: '@omega.js/devkit',
    version: '1.0.0',
    private: true,
  }, null, 2));

  const build = path.join(packageDir, 'build.js');
  fs.writeFileSync(build, [
    'const fs = require(\'fs\');',
    'const path = require(\'path\');',
    'module.exports = () => {',
    '  fs.appendFileSync(path.join(__dirname, \'builds.log\'), `${Date.now()}\\n`);',
    '};',
    '',
  ].join('\n'));

  const clauses = guarded ? [GUARD, build] : [build];
  fs.writeFileSync(path.join(packageDir, 'package.json'), JSON.stringify({
    name: '@omega.js/widget',
    version: '1.0.0',
    scripts: {
      prepare: `node -e "${clauses.map((file) => `require('${file}')()`).join(' && ')}"`,
    },
  }, null, 2));

  return { root, packageDir, buildsLog: path.join(packageDir, 'builds.log') };
}

/**
 * Write a consumer with a file: dependency on the scratch package.
 * @param {string} dir - Consumer directory.
 * @param {string} packageDir - The linked package's directory.
 * @returns {string} The consumer directory.
 */
function writeConsumer(dir, packageDir) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({
    name: 'fixture-consumer',
    version: '1.0.0',
    private: true,
    dependencies: { '@omega.js/widget': `file:${packageDir}` },
  }, null, 2));
  return dir;
}

/**
 * Run a real npm command in a directory. Offline: the only dependency is a
 * local file: path, so nothing is fetched.
 * @param {string[]} args - npm arguments (add --foreground-scripts to SEE the
 *   lifecycle output — npm buffers it away from a plain install, so the guard's
 *   notice lands on that channel; the flag changes nothing else).
 * @param {string} cwd - Working directory.
 * @returns {{status: number, stdout: string, stderr: string}}
 */
function npm(args, cwd) {
  const result = spawnSync('npm', [...args, '--offline', '--no-audit', '--no-fund'], {
    cwd,
    encoding: 'utf8',
    shell: process.platform === 'win32',
  });
  return { status: result.status, stdout: result.stdout || '', stderr: result.stderr || '' };
}

/** How many times the scratch package's prepare has built. */
function buildCount(buildsLog) {
  return fs.existsSync(buildsLog) ? fs.readFileSync(buildsLog, 'utf8').trim().split('\n').filter(Boolean).length : 0;
}

/** Capture console.warn around a call, restoring after. */
function captured(fn) {
  const warnings = [];
  const original = console.warn;
  console.warn = (...args) => warnings.push(args.join(' '));
  try {
    return { result: fn(), warnings: warnings.join('\n') };
  } finally {
    console.warn = original;
  }
}

// ── staying wired ───────────────────────────────────────────────────────────

/**
 * Write a scratch package prepare-package can build: src/, its config, and the
 * gated prepare script. The hooked variant mirrors the real packages exactly —
 * a TWO-command `after` array (a stand-in for the vendor hook, then rewire) —
 * because the gate only survives if prepare-package runs every entry.
 * @param {string} dir - Package directory.
 * @param {object} [options]
 * @param {boolean} [options.hooked] - Wire the after chain.
 * @param {boolean} [options.failing] - Make the FIRST after hook exit nonzero
 *   (what the vendor hook does on a bad reference), so the chain stops before
 *   the rewire entry ever runs (#870).
 * @param {string} [options.prepare] - The prepare script to write (default the
 *   shipped gate; a scratch package needs the guard by absolute path).
 * @returns {string} The package directory.
 */
function writePreparable(dir, options = {}) {
  const { hooked = true, failing = false, prepare = GUARDED_PREPARE } = options;
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'src', 'index.js'), 'module.exports = 1;\n');
  fs.writeFileSync(path.join(dir, 'package.json'), `${JSON.stringify({
    name: '@omega.js/widget',
    version: '1.0.0',
    main: './dist/index.js',
    scripts: { prepare },
    preparePackage: {
      input: './src',
      output: './dist',
      type: 'copy',
      hooks: hooked
        ? {
          after: [
            failing
              ? `node -e "require('fs').writeFileSync('${path.join(dir, 'first-hook.txt')}', 'ran'); process.exit(7)"`
              : `node -e "require('fs').writeFileSync('${path.join(dir, 'first-hook.txt')}', 'ran')"`,
            `node -e "require('${GUARD}').rewire()"`,
          ],
          afterBlocking: true,
        }
        : {},
    },
  }, null, 2)}\n`);
  return dir;
}

/** The `prepare` script currently on disk. */
function prepareScript(packageDir) {
  return JSON.parse(fs.readFileSync(path.join(packageDir, 'package.json'), 'utf8')).scripts.prepare;
}

// ── surviving a failed hook (#870) ──────────────────────────────────────────

// The gated one-liner exactly as every dist-building package.json carries it.
// Hard-coded on purpose: the rule these cases pin is that a prepare leaves THIS
// string on disk, whatever happened inside it, so the expectation can never be
// computed from the implementation it checks.
const GATED_SCRIPT = 'node -e "require(\'../devkit/tools/prepare-guard\').run()"';

/**
 * Make the real prepare-package resolvable from a scratch package (a symlink,
 * so its own requires still resolve from its real location).
 * @param {string} scratchRoot - Directory ABOVE the scratch package.
 */
function linkPreparePackage(scratchRoot) {
  const real = path.join(path.dirname(require.resolve('prepare-package')), '..');
  fs.mkdirSync(path.join(scratchRoot, 'node_modules'), { recursive: true });
  fs.symlinkSync(real, path.join(scratchRoot, 'node_modules', 'prepare-package'), 'dir');
}

describe('prepare-guard', () => {
  // ── the decision ────────────────────────────────────────────────────────────
  test('a consumer install reaching into the monorepo skips the prepare', (t) => {
    const scratch = makeScratch(t);
    const { packageDir } = writeMonorepo(scratch);
    const consumer = path.join(scratch, '..', 'brand');

    const decision = prepareDecision({
      packageDir,
      env: { npm_command: 'install', npm_config_local_prefix: consumer, INIT_CWD: consumer },
    });

    assert.strictEqual(decision.skip, true);
    assert.strictEqual(decision.reason, 'consumer-install');
    assert.strictEqual(decision.monorepoRoot, scratch);
  });

  test('an uninstalled checkout skips on any install, wherever the root is (npm reifies a linked prepare before that checkout is installed)', (t) => {
    const scratch = makeScratch(t);
    const { root, packageDir } = writeMonorepo(path.join(scratch, 'monorepo'), { installed: false });

    // A brand outside the checkout, and a brand INSIDE it (the snapshot a nested
    // brand deploys): both skip, because there is no prepare-package to build with
    for (const installRoot of [path.join(scratch, 'brand'), path.join(root, 'brands', 'brand')]) {
      const decision = prepareDecision({ packageDir, env: { npm_command: 'ci', npm_config_local_prefix: installRoot } });
      assert.strictEqual(decision.skip, true);
      assert.strictEqual(decision.reason, 'monorepo-uninstalled');
    }

    const { result, warnings } = captured(() => guardPrepare({ packageDir, env: { npm_command: 'ci', npm_config_local_prefix: path.join(scratch, 'brand') } }));
    assert.strictEqual(result, false);
    assert.match(warnings, /not installed yet/);

    // The same package with the checkout installed builds for its own root
    fs.mkdirSync(path.join(root, 'node_modules'));
    assert.strictEqual(prepareDecision({ packageDir, env: { npm_command: 'install', npm_config_local_prefix: root } }).skip, false);
  });

  test('npm ci in a consumer skips too — it installs the tree the same way', (t) => {
    const scratch = makeScratch(t);
    const { packageDir } = writeMonorepo(scratch);

    const decision = prepareDecision({
      packageDir,
      env: { npm_command: 'ci', npm_config_local_prefix: path.join(scratch, '..', 'brand') },
    });

    assert.strictEqual(decision.skip, true);
  });

  test('INIT_CWD is the fallback when npm names no local prefix', (t) => {
    const scratch = makeScratch(t);
    const { packageDir } = writeMonorepo(scratch);

    const decision = prepareDecision({
      packageDir,
      env: { npm_command: 'install', INIT_CWD: path.join(scratch, '..', 'brand') },
    });

    assert.strictEqual(decision.skip, true);
    assert.strictEqual(decision.reason, 'consumer-install');
  });

  test("the monorepo's own root install builds", (t) => {
    const scratch = makeScratch(t);
    const { packageDir } = writeMonorepo(scratch);

    const decision = prepareDecision({
      packageDir,
      env: { npm_command: 'install', npm_config_local_prefix: scratch, INIT_CWD: scratch },
    });

    assert.strictEqual(decision.skip, false);
    assert.strictEqual(decision.reason, 'monorepo-install');
  });

  test('a workspace install builds — npm runs it from the monorepo root', (t) => {
    const scratch = makeScratch(t);
    const { packageDir } = writeMonorepo(scratch);

    const decision = prepareDecision({
      packageDir,
      env: {
        npm_command: 'install',
        npm_config_local_prefix: scratch,
        INIT_CWD: scratch,
        npm_config_workspace: 'packages/widget',
      },
    });

    assert.strictEqual(decision.skip, false);
    assert.strictEqual(decision.reason, 'monorepo-install');
  });

  test('an install typed inside the package builds — its root is still the monorepo', (t) => {
    const scratch = makeScratch(t);
    const { packageDir } = writeMonorepo(scratch);

    const decision = prepareDecision({
      packageDir,
      env: { npm_command: 'install', npm_config_local_prefix: scratch, INIT_CWD: packageDir },
    });

    assert.strictEqual(decision.skip, false);
  });

  test('an install from a brand INSIDE the monorepo builds — it is a monorepo workflow', (t) => {
    const scratch = makeScratch(t);
    const { packageDir } = writeMonorepo(scratch);
    const brand = path.join(scratch, 'brands', 'sandbox-brand');
    fs.mkdirSync(brand, { recursive: true });

    const decision = prepareDecision({
      packageDir,
      env: { npm_command: 'install', npm_config_local_prefix: brand, INIT_CWD: brand },
    });

    assert.strictEqual(decision.skip, false);
    assert.strictEqual(decision.reason, 'monorepo-install');
  });

  test('npm update, rebuild and dedupe in a consumer skip too — each re-runs a file:-linked prepare', (t) => {
    const scratch = makeScratch(t);
    const { packageDir } = writeMonorepo(scratch);
    const consumer = path.join(scratch, '..', 'brand');

    for (const command of ['update', 'rebuild', 'dedupe']) {
      const decision = prepareDecision({
        packageDir,
        env: { npm_command: command, npm_config_local_prefix: consumer, INIT_CWD: consumer },
      });
      assert.strictEqual(decision.skip, true, command);
      assert.strictEqual(decision.reason, 'consumer-install', command);
    }
  });

  test("the monorepo's own update/rebuild/dedupe still builds", (t) => {
    const scratch = makeScratch(t);
    const { packageDir } = writeMonorepo(scratch);

    for (const command of ['update', 'rebuild', 'dedupe']) {
      const decision = prepareDecision({
        packageDir,
        env: { npm_command: command, npm_config_local_prefix: scratch, INIT_CWD: scratch },
      });
      assert.strictEqual(decision.skip, false, command);
      assert.strictEqual(decision.reason, 'monorepo-install', command);
    }
  });

  test('the pack/publish prepare lane always builds, wherever it was invoked from', (t) => {
    const scratch = makeScratch(t);
    const { packageDir } = writeMonorepo(scratch);
    const elsewhere = path.join(scratch, '..', 'elsewhere');

    for (const command of ['pack', 'publish']) {
      const decision = prepareDecision({
        packageDir,
        env: { npm_command: command, npm_config_local_prefix: elsewhere, INIT_CWD: elsewhere },
      });
      assert.strictEqual(decision.skip, false, command);
      assert.strictEqual(decision.reason, 'not-install', command);
    }
  });

  test('a manual `npm run prepare` builds — run-script is not an install', (t) => {
    const scratch = makeScratch(t);
    const { packageDir } = writeMonorepo(scratch);

    const decision = prepareDecision({
      packageDir,
      env: { npm_command: 'run-script', npm_lifecycle_event: 'prepare', npm_config_local_prefix: scratch },
    });

    assert.strictEqual(decision.skip, false);
    assert.strictEqual(decision.reason, 'not-install');
  });

  test('a package outside any monorepo checkout builds', (t) => {
    const scratch = makeScratch(t);
    const loose = path.join(scratch, 'loose-package');
    fs.mkdirSync(loose, { recursive: true });
    fs.writeFileSync(path.join(loose, 'package.json'), JSON.stringify({ name: '@omega.js/widget', version: '1.0.0' }));

    const decision = prepareDecision({
      packageDir: loose,
      env: { npm_command: 'install', npm_config_local_prefix: path.join(scratch, '..', 'brand') },
    });

    assert.strictEqual(decision.skip, false);
    assert.strictEqual(decision.reason, 'no-monorepo');
  });

  test('an install that names no root builds — no evidence is not evidence of a consumer', (t) => {
    const scratch = makeScratch(t);
    const { packageDir } = writeMonorepo(scratch);

    const decision = prepareDecision({ packageDir, env: { npm_command: 'install' } });

    assert.strictEqual(decision.skip, false);
    assert.strictEqual(decision.reason, 'no-install-root');
  });

  // ── the gate ────────────────────────────────────────────────────────────────
  test('the gate returns false and prints ONE line naming the package, the install and the watch', (t) => {
    const scratch = makeScratch(t);
    const { packageDir } = writeMonorepo(scratch);
    const consumer = path.join(scratch, '..', 'brand');

    const { result, warnings } = captured(() => guardPrepare({
      packageDir,
      env: { npm_command: 'install', npm_config_local_prefix: consumer },
    }));

    assert.strictEqual(result, false);
    assert.strictEqual(warnings.split('\n').length, 1);
    assert.match(warnings, /@omega\.js\/widget/);
    assert.match(warnings, new RegExp(path.resolve(consumer).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.match(warnings, /npm start/);
  });

  test('the gate returns true and stays silent for a monorepo install', (t) => {
    const scratch = makeScratch(t);
    const { packageDir } = writeMonorepo(scratch);

    const { result, warnings } = captured(() => guardPrepare({
      packageDir,
      env: { npm_command: 'install', npm_config_local_prefix: scratch },
    }));

    assert.strictEqual(result, true);
    assert.strictEqual(warnings, '');
  });

  // ── real npm ────────────────────────────────────────────────────────────────
  test('WITHOUT the guard, a consumer npm install rebuilds the linked package (the bug)', (t) => {
    const scratch = makeScratch(t);
    const { root, packageDir, buildsLog } = writeMonorepo(path.join(scratch, 'monorepo'), { guarded: false });
    const consumer = writeConsumer(path.join(scratch, 'brand'), packageDir);

    assert.strictEqual(npm(['install'], root).status, 0);
    const afterMonorepoInstall = buildCount(buildsLog);
    assert.ok(afterMonorepoInstall >= 1, 'the monorepo install builds');

    const install = npm(['install'], consumer);
    assert.strictEqual(install.status, 0);
    assert.ok(buildCount(buildsLog) > afterMonorepoInstall, 'npm ran the prepare inside the monorepo package');
  });

  test('WITH the guard, a consumer npm install leaves the linked package untouched', (t) => {
    const scratch = makeScratch(t);
    const { root, packageDir, buildsLog } = writeMonorepo(path.join(scratch, 'monorepo'));
    const consumer = writeConsumer(path.join(scratch, 'brand'), packageDir);

    assert.strictEqual(npm(['install'], root).status, 0);
    const afterMonorepoInstall = buildCount(buildsLog);
    assert.ok(afterMonorepoInstall >= 1, 'the monorepo install still builds');

    const install = npm(['install'], consumer);
    assert.strictEqual(install.status, 0, install.stderr);
    assert.strictEqual(buildCount(buildsLog), afterMonorepoInstall, 'no rebuild inside the monorepo package');
    assert.ok(fs.existsSync(path.join(consumer, 'node_modules', '@omega.js', 'widget')), 'the link is still installed');

    // Same install with the lifecycle output shown: the notice is on the wire
    fs.rmSync(path.join(consumer, 'node_modules'), { recursive: true, force: true });
    const loud = npm(['install', '--foreground-scripts'], consumer);
    assert.strictEqual(loud.status, 0, loud.stderr);
    assert.strictEqual(buildCount(buildsLog), afterMonorepoInstall, 'still no rebuild');
    assert.match(`${loud.stdout}${loud.stderr}`, /skipped @omega\.js\/widget's prepare/);
  });

  test('WITH the guard, `npm pack` in the linked package still builds its dist', (t) => {
    const scratch = makeScratch(t);
    const { root, packageDir, buildsLog } = writeMonorepo(path.join(scratch, 'monorepo'));

    assert.strictEqual(npm(['install'], root).status, 0);
    const afterMonorepoInstall = buildCount(buildsLog);

    const pack = npm(['pack', '--dry-run'], packageDir);
    assert.strictEqual(pack.status, 0, pack.stderr);
    assert.strictEqual(buildCount(buildsLog), afterMonorepoInstall + 1, 'the publish lane built');
  });

  test('a real prepare-package build overwrites the gate (why rewire exists)', (t) => {
    const scratch = makeScratch(t);
    const packageDir = writePreparable(path.join(scratch, 'widget'), { hooked: false });

    const built = spawnSync(process.execPath, ['-e', `require('${require.resolve('prepare-package')}')()`], {
      cwd: packageDir,
      encoding: 'utf8',
    });

    assert.strictEqual(built.status, 0, built.stderr);
    assert.strictEqual(prepareScript(packageDir), UNGUARDED_PREPARE, 'prepare-package owns scripts.prepare');
  });

  test('the after CHAIN puts the gate back on every real prepare-package build', (t) => {
    const scratch = makeScratch(t);
    const packageDir = writePreparable(path.join(scratch, 'widget'));

    const built = spawnSync(process.execPath, ['-e', `require('${require.resolve('prepare-package')}')()`], {
      cwd: packageDir,
      encoding: 'utf8',
    });

    assert.strictEqual(built.status, 0, built.stderr);
    // Every entry of the array runs, not just the first: the gate is the LAST one
    assert.ok(fs.existsSync(path.join(packageDir, 'first-hook.txt')), 'the first after hook ran');
    assert.strictEqual(prepareScript(packageDir), GUARDED_PREPARE);
    assert.ok(fs.existsSync(path.join(packageDir, 'dist', 'index.js')), 'the build still ran');
  });

  test('rewire is idempotent — an already-gated manifest is left byte-identical', (t) => {
    const scratch = makeScratch(t);
    const packageDir = writePreparable(path.join(scratch, 'widget'));
    const manifestPath = path.join(packageDir, 'package.json');
    const before = fs.readFileSync(manifestPath, 'utf8');

    assert.strictEqual(rewire({ packageDir }), false);
    assert.strictEqual(fs.readFileSync(manifestPath, 'utf8'), before);
  });

  test('rewire never stomps a prepare it does not own', (t) => {
    const scratch = makeScratch(t);
    const packageDir = writePreparable(path.join(scratch, 'widget'));
    const manifestPath = path.join(packageDir, 'package.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    manifest.scripts.prepare = 'node scripts/build.js';
    fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

    assert.strictEqual(rewire({ packageDir }), false);
    assert.strictEqual(prepareScript(packageDir), 'node scripts/build.js');
  });

  test('GUARDED_PREPARE is the gated one-liner the packages carry', () => {
    assert.strictEqual(GUARDED_PREPARE, GATED_SCRIPT);
  });

  test('a prepare whose after hook FAILS still leaves the gate wired (#870)', (t) => {
    const scratch = makeScratch(t);
    linkPreparePackage(scratch);
    const packageDir = writePreparable(path.join(scratch, 'widget'), {
      failing: true,
      // The shipped gate, with the guard reached by absolute path (a scratch
      // package has no devkit sibling to hop to)
      prepare: GUARDED_PREPARE.replace('../devkit/tools/prepare-guard', GUARD),
    });

    const built = npm(['run', 'prepare'], packageDir);

    assert.notStrictEqual(built.status, 0, 'the hook failure is still loud');
    assert.ok(fs.existsSync(path.join(packageDir, 'first-hook.txt')), 'the failing hook ran');
    assert.ok(fs.existsSync(path.join(packageDir, 'dist', 'index.js')), 'the build itself ran');
    assert.strictEqual(prepareScript(packageDir), GATED_SCRIPT, 'the gate is back even though the chain died');
  });

  test('a prepare that ends on a string nobody owns exits NONZERO (C4)', (t) => {
    const scratch = makeScratch(t);
    linkPreparePackage(scratch);
    const packageDir = writePreparable(path.join(scratch, 'widget'), {
      hooked: false,
      prepare: GUARDED_PREPARE.replace('../devkit/tools/prepare-guard', GUARD),
    });

    // An after hook that leaves scripts.prepare on a THIRD string: rewire refuses
    // to touch a prepare nobody owns, so the build ends with the #350 gate off.
    // npm buffers the warning away from a plain install, so the only signal a
    // lane can act on is the exit code.
    const manifestPath = path.join(packageDir, 'package.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    manifest.preparePackage.hooks = {
      after: [`node -e "const f=require('fs');const m=JSON.parse(f.readFileSync('${manifestPath}','utf8'));m.scripts.prepare='node scripts/build.js';f.writeFileSync('${manifestPath}', JSON.stringify(m,null,2)+'\\n')"`],
      afterBlocking: true,
    };
    fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

    const built = npm(['run', 'prepare'], packageDir);

    assert.ok(fs.existsSync(path.join(packageDir, 'dist', 'index.js')), 'the build itself ran');
    assert.notStrictEqual(built.status, 0, 'an ungated prepare ended green');
    assert.strictEqual(prepareScript(packageDir), 'node scripts/build.js', 'the deliberate prepare is left alone');
  });

  test('the freshness heal never leaves a manifest its prepare stripped (#870)', (t) => {
    delete process.env.OMEGA_SKIP_FRESHNESS;
    delete process.env.OMEGA_FRESH_REEXEC;
    const scratch = makeScratch(t);
    const root = path.join(scratch, 'monorepo');
    const packageDir = path.join(root, 'packages', 'widget');

    // A monorepo-shaped checkout: the heal reads the gate from the devkit BESIDE
    // the package it prepared, the same hop the gated script's relative require makes
    fs.mkdirSync(path.join(root, 'node_modules'), { recursive: true });
    fs.mkdirSync(path.join(root, 'packages', 'devkit', 'tools'), { recursive: true });
    fs.writeFileSync(path.join(root, 'package.json'), `${JSON.stringify({ name: 'omega', version: '1.0.0', private: true }, null, 2)}\n`);
    fs.writeFileSync(path.join(root, 'packages', 'devkit', 'package.json'), `${JSON.stringify({ name: '@omega.js/devkit', version: '1.0.0', private: true }, null, 2)}\n`);
    fs.copyFileSync(GUARD, path.join(root, 'packages', 'devkit', 'tools', 'prepare-guard.js'));
    // The guard's own ../src requires resolve to the real devkit source beside it.
    fs.symlinkSync(path.join(__dirname, '..', 'src'), path.join(root, 'packages', 'devkit', 'src'), 'dir');

    // The package: src/, an EMPTY dist (stale, so the heal fires), and a prepare
    // that strips the gate and then DIES: prepare-package's manifest write
    // followed by a hook that fails, with nothing left to put the gate back
    fs.mkdirSync(path.join(packageDir, 'src'), { recursive: true });
    fs.mkdirSync(path.join(packageDir, 'dist'), { recursive: true });
    fs.writeFileSync(path.join(packageDir, 'src', 'index.js'), 'module.exports = 1;\n');
    fs.writeFileSync(path.join(packageDir, 'strip.js'), [
      "const fs = require('fs');",
      "const path = require('path');",
      "const manifestPath = path.join(__dirname, 'package.json');",
      "const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));",
      `manifest.scripts.prepare = ${JSON.stringify(UNGUARDED_PREPARE)};`,
      'fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\\n`);',
      'process.exit(7);',
      '',
    ].join('\n'));
    fs.writeFileSync(path.join(packageDir, 'package.json'), `${JSON.stringify({
      name: '@omega.js/widget',
      version: '1.0.0',
      main: './dist/index.js',
      scripts: { prepare: 'node strip.js' },
    }, null, 2)}\n`);

    const consumer = path.join(scratch, 'consumer');
    fs.mkdirSync(path.join(consumer, 'node_modules', '@omega.js'), { recursive: true });
    fs.writeFileSync(path.join(consumer, 'package.json'), `${JSON.stringify({ name: 'consumer', version: '1.0.0' }, null, 2)}\n`);
    fs.symlinkSync(packageDir, path.join(consumer, 'node_modules', '@omega.js', 'widget'), 'dir');

    const healed = local.ensureFreshLocalDist({ packageName: '@omega.js/widget', fromDir: consumer });

    assert.strictEqual(healed.status, 'heal-failed', 'the prepare failure is still a loud stop');
    assert.strictEqual(prepareScript(packageDir), GATED_SCRIPT, 'the heal restored the gate its prepare stripped');
  });

  test('the guard and local.js answer isMonorepoRoot from the one function in monorepo-root.js', (t) => {
    // A pass-through spy on the one export, then a fresh guard: a private copy
    // inside the guard decides the same case without ever asking it.
    const scratch = makeScratch(t);
    const { packageDir } = writeMonorepo(scratch);
    const home = require('../src/monorepo-root');
    const asked = [];
    const original = home.isMonorepoRoot;
    const guardPath = require.resolve('../tools/prepare-guard');
    home.isMonorepoRoot = (dir) => {
      asked.push(dir);
      return original(dir);
    };
    t.after(() => {
      home.isMonorepoRoot = original;
      delete require.cache[guardPath];
    });
    delete require.cache[guardPath];

    const decision = require(guardPath).prepareDecision({
      packageDir,
      env: { npm_command: 'install', npm_config_local_prefix: path.join(scratch, '..', 'brand') },
    });

    assert.strictEqual(decision.monorepoRoot, scratch);
    assert.ok(asked.includes(scratch), 'the guard found the root through monorepo-root.js');
    assert.strictEqual(local.isMonorepoRoot, original, 'local.js hands out that same function');
  });

  test('every dist-building package carries the gate, with rewire ahead of the hook that can fail', () => {
    const packagesDir = path.join(__dirname, '..', '..');
    const rewireHook = 'node -e "require(\'@omega.js/devkit/prepare-guard\').rewire()"';
    const gated = [];

    for (const name of fs.readdirSync(packagesDir).sort()) {
      const manifestPath = path.join(packagesDir, name, 'package.json');
      if (!fs.existsSync(manifestPath)) {
        continue;
      }
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      if (!manifest.scripts || !manifest.scripts.prepare) {
        continue; // Nothing to build, nothing for a consumer install to reach into
      }

      gated.push(name);
      assert.strictEqual(manifest.scripts.prepare, GATED_SCRIPT, `${name}'s prepare is the gate`);
      // The prepare:watch lane never runs scripts.prepare, so its only restore is
      // this hook: it goes FIRST, ahead of a vendor hook that can die (#870)
      const after = ((manifest.preparePackage || {}).hooks || {}).after || [];
      assert.strictEqual(after[0], rewireHook, `${name} rewires before any hook that can fail`);
    }

    assert.deepStrictEqual(gated, ['backend', 'client', 'desktop', 'extension', 'manager', 'mcp-router', 'web']);
  });
});
