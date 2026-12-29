/**
 * Unit pins for the journey harness: the JourneyRun shape, its pure helpers, and
 * startServer's ready/fail scan on a plain node child. The stages themselves are the root test/e2e/journey.serial.test.js, a real
 * outside-monorepo brand birth, and are exercised there, not here.
 */
const assert = require('node:assert/strict');
const { describe, test, mkTmp, applyEnv } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const HARNESS_PATH = path.join(__dirname, '..', '..', '..', 'src', 'test', 'journey-harness.js');
const harness = require(HARNESS_PATH);
const {
  JourneyRun, latestRunFile, discoverBrandTargets,
} = harness;
const { isInside } = require('../../../src/typed-path.js');

const STORED_LOGIN_VARS = ['GH_CONFIG_DIR', 'XDG_CONFIG_HOME', 'CLOUDSDK_CONFIG', 'GOOGLE_APPLICATION_CREDENTIALS'];
// The machine may set any of these itself; cleared once for the whole file, so "none is set" reads plainly
applyEnv(STORED_LOGIN_VARS);

const STAGES = ['clone', 'onboard', 'link', 'bootDev', 'homepage', 'sampleContent', 'shutdown', 'manage'];

/** A run bound to a throwaway log dir: no brand, no children. */
function runInTempLogDir(options = {}) {
  const logDir = mkTmp('journey-run-');
  const lines = [];
  const run = new JourneyRun({
    monorepoRoot: os.tmpdir(),
    spec: { id: 'journey-brand' },
    logDir,
    log: (line) => lines.push(line),
    ...options,
  });
  return { run, logDir, lines };
}

/** A run whose clone already landed: a temp root holding the brand dir, as clone() leaves it. */
function runWithClonedBrand(options = {}) {
  const made = runInTempLogDir(options);
  // The kit's scratch folder, so a kept brand still goes at exit
  const tempRoot = mkTmp('omega-journey-');
  made.run.tempRoot = tempRoot;
  made.run.brandRoot = path.join(tempRoot, 'journey-brand');
  fs.mkdirSync(made.run.brandRoot);
  fs.writeFileSync(path.join(made.run.brandRoot, 'package.json'), '{}');
  return { ...made, tempRoot };
}

/** Has `child` not exited yet? A signal exit leaves exitCode null, so both are read. */
function running(child) {
  return child.exitCode === null && child.signalCode === null;
}

/** Resolves once `child` has exited, rejecting past `ms`. */
function exitWithin(child, ms) {
  if (!running(child)) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`child still running after ${ms} ms`)), ms);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

/** A node child that prints `lines`, then stays alive until stopped. */
function printThenSleep(lines) {
  return `${lines.map((line) => `console.log(${JSON.stringify(line)});`).join(' ')} setTimeout(() => {}, 30000);`;
}

/** `YYYY-MM-DD`, `days` before today in UTC. */
function daysAgo(days) {
  return new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
}

describe('journey-harness', () => {
  test('childEnv puts the stored-login redirects under the run temp root only when scrubbed', () => {
    const { run, logDir } = runInTempLogDir();
    // clone() sets the temp root; a unit run supplies its own
    run.tempRoot = logDir;

    // What sits at each of them is credential-scrub.test.js's
    const scrubbed = run.childEnv({}, { scrub: true });
    for (const key of STORED_LOGIN_VARS) assert.ok(isInside(logDir, scrubbed[key]), `${key}: ${scrubbed[key]}`);

    const plain = run.childEnv();
    for (const key of STORED_LOGIN_VARS) assert.strictEqual(key in plain, false, key);
  });

  test('childEnv points OMEGA_HOME at the omega-home folder under the run temp root, scrubbed or not', () => {
    const { run, logDir } = runInTempLogDir();
    run.tempRoot = logDir;

    assert.strictEqual(run.childEnv({}, { scrub: true }).OMEGA_HOME, path.join(logDir, 'omega-home'));
    assert.strictEqual(run.childEnv().OMEGA_HOME, path.join(logDir, 'omega-home'));
  });

  test('childEnv puts every command on the ports of tests, scrubbed or not', () => {
    const { run, logDir } = runInTempLogDir();
    run.tempRoot = logDir;

    assert.strictEqual(run.childEnv({}, { scrub: true }).OMEGA_TEST_PORTS, 'true');
    assert.strictEqual(run.childEnv().OMEGA_TEST_PORTS, 'true');
  });

  test('latestRunFile picks the newest .omega/runs entry; null without one', () => {
    const root = mkTmp('journey-unit-');
    assert.strictEqual(latestRunFile(root), null);

    const runsDir = path.join(root, '.omega', 'runs');
    fs.mkdirSync(runsDir, { recursive: true });
    assert.strictEqual(latestRunFile(root), null); // empty dir

    fs.writeFileSync(path.join(runsDir, '2026-07-17T01-00-00.json'), '{}');
    fs.writeFileSync(path.join(runsDir, '2026-07-17T02-30-00.json'), '{}');
    fs.writeFileSync(path.join(runsDir, 'notes.txt'), 'ignored');
    assert.strictEqual(latestRunFile(root), path.join(runsDir, '2026-07-17T02-30-00.json'));
  });

  test('discoverBrandTargets returns package.json-bearing target dirs in journey order', () => {
    const root = mkTmp('journey-unit-');
    assert.deepStrictEqual(discoverBrandTargets(root), []); // no targets/ at all

    for (const name of ['extension', 'backend', 'web', 'desktop', 'docs']) {
      fs.mkdirSync(path.join(root, 'targets', name), { recursive: true });
      fs.writeFileSync(path.join(root, 'targets', name, 'package.json'), '{}');
    }
    fs.mkdirSync(path.join(root, 'targets', 'no-manifest')); // skipped: no package.json

    assert.deepStrictEqual(discoverBrandTargets(root).map((dir) => path.basename(dir)), ['web', 'backend', 'desktop', 'extension', 'docs']);
  });

  // --- JourneyRun: one method per stage, no step recorder ---
  test('JourneyRun carries one method per stage plus finish, each taking no argument (the run state is its input)', () => {
    for (const name of [...STAGES, 'finish']) {
      assert.strictEqual(typeof JourneyRun.prototype[name], 'function', name);
      assert.strictEqual(JourneyRun.prototype[name].length, 0, `${name} takes no argument`);
    }
  });

  test('the harness exports checkPreconditions, latestRunFile and discoverBrandTargets, and no runJourney or step', () => {
    assert.strictEqual('runJourney' in harness, false, 'runJourney export');
    assert.strictEqual('step' in JourneyRun.prototype, false, 'JourneyRun.prototype.step');
    for (const name of ['checkPreconditions', 'latestRunFile', 'discoverBrandTargets']) {
      assert.strictEqual(typeof harness[name], 'function', name);
    }
  });

  test('a JourneyRun keeps no step recorder and writes no steps.log', () => {
    const { run, logDir } = runInTempLogDir();
    for (const key of ['step', 'steps', 'stepsLog', 'status']) {
      assert.strictEqual(run[key], undefined, key);
    }
    assert.strictEqual(fs.existsSync(path.join(logDir, 'steps.log')), false);
  });

  test('the harness source imports no steps-log', () => {
    const source = fs.readFileSync(HARNESS_PATH, 'utf8');
    assert.strictEqual(/steps-log/.test(source), false, 'a steps-log mention');
  });

  // --- startServer: ready lines resolve, a fail line rejects at once ---
  test('startServer rejects ready on a failPatterns match, naming the stage, the key and the line', { timeout: 20000 }, async () => {
    const { run } = runInTempLogDir();
    const server = run.startServer('dev', process.execPath, ['-e', printThenSleep(['booting', 'Persona seeding failed: no trigger'])], {
      cwd: os.tmpdir(),
      env: process.env,
      readyPatterns: { ready: /never printed/ },
      failPatterns: { seed: /Persona seeding failed/ },
      timeout: 10000,
    });
    try {
      await assert.rejects(server.ready, { message: /^dev failed on seed: Persona seeding failed: no trigger/ });
      await exitWithin(server.child, 5000);
    } finally {
      if (running(server.child)) await server.stop();
    }
  });

  test('startServer resolves ready when every ready pattern prints and no fail pattern does', { timeout: 20000 }, async () => {
    const { run } = runInTempLogDir();
    const server = run.startServer('dev', process.execPath, ['-e', printThenSleep(['Emulator ready. Press Ctrl+C', '✓ Personas seeded (91 accounts)'])], {
      cwd: os.tmpdir(),
      env: process.env,
      readyPatterns: { backend: /Emulator ready\. Press Ctrl\+C/i, seeded: /✓ Personas seeded \(\d+ accounts\)/ },
      failPatterns: { seed: /Persona seeding failed/ },
      timeout: 10000,
    });
    try {
      await server.ready;
      assert.strictEqual(server.matches.seeded[0], '✓ Personas seeded (91 accounts)');
      await server.stop();
      await exitWithin(server.child, 5000);
    } finally {
      if (running(server.child)) await server.stop();
    }
  });

  test('bootDev() starts omega dev without the watch of the omega repo', async (t) => {
    const { run } = runWithClonedBrand();
    fs.mkdirSync(path.join(run.brandRoot, 'targets', 'web'), { recursive: true });
    // Only what `omega dev` is started with is asked here, so its bin notes that and says it is ready
    const bin = path.join(run.brandRoot, 'node_modules', '.bin', 'omega');
    const noted = path.join(run.brandRoot, 'skip-watch');
    fs.mkdirSync(path.dirname(bin), { recursive: true });
    fs.writeFileSync(bin, `#!${process.execPath}
require('node:fs').writeFileSync(${JSON.stringify(noted)}, String(process.env.OMEGA_SKIP_WATCH));
${printThenSleep(['Dev server: http://localhost:0'])}
`, { mode: 0o755 });
    t.after(() => run.devStack?.stop());

    await run.bootDev();

    assert.strictEqual(fs.readFileSync(noted, 'utf8'), '1');
  });

  // --- stages that run on plain files ---
  test('finish() removes the temp brand of a complete run', async () => {
    const { run, tempRoot } = runWithClonedBrand();
    run.complete = true;
    await run.finish();
    assert.strictEqual(fs.existsSync(tempRoot), false);
  });

  test('finish() keeps the temp brand of a run that never completed, and names it', async () => {
    const { run, lines } = runWithClonedBrand();
    await run.finish();
    assert.strictEqual(fs.existsSync(path.join(run.brandRoot, 'package.json')), true);
    assert.ok(lines.join('\n').includes(`brand kept for inspection: ${run.brandRoot}`));
  });

  test('finish() keeps the temp brand of a complete run asked to keep it', async () => {
    // The lane turns OMEGA_JOURNEY_KEEP=1 into this option; the harness reads no env for it
    const { run } = runWithClonedBrand({ keep: true });
    run.complete = true;
    await run.finish();
    assert.strictEqual(fs.existsSync(path.join(run.brandRoot, 'package.json')), true);
  });

  test('sampleContent() names the 11 materialized posts of the web target', async () => {
    const { run } = runWithClonedBrand();
    const sampleRoot = path.join(run.brandRoot, 'targets', 'web', '.omega', 'sample-content');
    fs.mkdirSync(path.join(sampleRoot, '_posts'), { recursive: true });
    fs.writeFileSync(path.join(sampleRoot, '.gitignore'), '*\n');
    // Rolling dates: the newest post sits ten days back
    for (let i = 0; i < 11; i += 1) {
      fs.writeFileSync(path.join(sampleRoot, '_posts', `${daysAgo(10 + i)}-sample-${i}.md`), '---\n---\n');
    }

    const detail = await run.sampleContent();
    assert.match(detail, new RegExp(`^11 posts, newest ${daysAgo(10)}`));
  });

  test('sampleContent() throws when the web target materialized no post', async () => {
    const { run } = runWithClonedBrand();
    const sampleRoot = path.join(run.brandRoot, 'targets', 'web', '.omega', 'sample-content');
    fs.mkdirSync(path.join(sampleRoot, '_posts'), { recursive: true });
    fs.writeFileSync(path.join(sampleRoot, '.gitignore'), '*\n');

    await assert.rejects(run.sampleContent(), { message: /expected 11 sample posts, found 0/ });
  });
});
