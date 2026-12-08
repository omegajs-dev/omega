/**
 * Unit pins for the journey harness: the JourneyRun shape, its pure helpers, and
 * startServer's ready/fail scan on a plain node child. The stages themselves are the root `test:journey` lane, a real
 * outside-monorepo brand birth, and are exercised there, not here.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const HARNESS_PATH = path.join(__dirname, '..', 'src', 'test', 'journey-harness.js');
const harness = require(HARNESS_PATH);
const {
  JourneyRun, latestRunFile, discoverBrandTargets,
} = harness;

const STORED_LOGIN_VARS = ['GH_CONFIG_DIR', 'XDG_CONFIG_HOME', 'CLOUDSDK_CONFIG', 'GOOGLE_APPLICATION_CREDENTIALS'];
const STAGES = ['clone', 'onboard', 'link', 'bootDev', 'homepage', 'sampleContent', 'shutdown', 'manage'];

/** A run bound to a throwaway log dir: no brand, no children. */
function runInTempLogDir(options = {}) {
  const logDir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'journey-run-'));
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
  const tempRoot = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'omega-journey-'));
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

    // The machine may set any of these itself; cleared here so "none is set" reads plainly
    const saved = Object.fromEntries(STORED_LOGIN_VARS.map((key) => [key, process.env[key]]));
    for (const key of STORED_LOGIN_VARS) delete process.env[key];

    try {
      const scrubbed = run.childEnv({}, { scrub: true });
      assert.strictEqual(scrubbed.GH_CONFIG_DIR, path.join(logDir, 'gh'));
      assert.strictEqual(scrubbed.XDG_CONFIG_HOME, path.join(logDir, 'xdg'));
      assert.strictEqual(scrubbed.CLOUDSDK_CONFIG, path.join(logDir, 'gcloud'));
      assert.strictEqual(scrubbed.GOOGLE_APPLICATION_CREDENTIALS, path.join(logDir, 'gcloud', 'application_default_credentials.json'));

      const plain = run.childEnv();
      for (const key of STORED_LOGIN_VARS) assert.strictEqual(key in plain, false, key);
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value !== undefined) process.env[key] = value;
      }
      fs.rmSync(logDir, { recursive: true, force: true });
    }
  });

  test('childEnv points OMEGA_HOME at the omega-home folder under the run temp root, scrubbed or not', () => {
    const { run, logDir } = runInTempLogDir();
    run.tempRoot = logDir;

    try {
      assert.strictEqual(run.childEnv({}, { scrub: true }).OMEGA_HOME, path.join(logDir, 'omega-home'));
      assert.strictEqual(run.childEnv().OMEGA_HOME, path.join(logDir, 'omega-home'));
    } finally {
      fs.rmSync(logDir, { recursive: true, force: true });
    }
  });

  test('latestRunFile picks the newest .omega/runs entry; null without one', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'journey-unit-'));
    assert.strictEqual(latestRunFile(root), null);

    const runsDir = path.join(root, '.omega', 'runs');
    fs.mkdirSync(runsDir, { recursive: true });
    assert.strictEqual(latestRunFile(root), null); // empty dir

    fs.writeFileSync(path.join(runsDir, '2026-07-17T01-00-00.json'), '{}');
    fs.writeFileSync(path.join(runsDir, '2026-07-17T02-30-00.json'), '{}');
    fs.writeFileSync(path.join(runsDir, 'notes.txt'), 'ignored');
    assert.strictEqual(latestRunFile(root), path.join(runsDir, '2026-07-17T02-30-00.json'));

    fs.rmSync(root, { recursive: true, force: true });
  });

  test('discoverBrandTargets returns package.json-bearing target dirs in journey order', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'journey-unit-'));
    assert.deepStrictEqual(discoverBrandTargets(root), []); // no targets/ at all

    for (const name of ['extension', 'backend', 'web', 'desktop', 'docs']) {
      fs.mkdirSync(path.join(root, 'targets', name), { recursive: true });
      fs.writeFileSync(path.join(root, 'targets', name, 'package.json'), '{}');
    }
    fs.mkdirSync(path.join(root, 'targets', 'no-manifest')); // skipped: no package.json

    assert.deepStrictEqual(discoverBrandTargets(root).map((dir) => path.basename(dir)), ['web', 'backend', 'desktop', 'extension', 'docs']);

    fs.rmSync(root, { recursive: true, force: true });
  });

  // --- JourneyRun: one method per stage, no step recorder ---
  test('JourneyRun carries one method per stage plus finish, each taking no argument (the run state is its input)', () => {
    for (const name of [...STAGES, 'finish']) {
      assert.strictEqual(typeof JourneyRun.prototype[name], 'function', name);
      assert.strictEqual(JourneyRun.prototype[name].length, 0, `${name} takes no argument`);
    }
  });

  test('runJourney and step are gone; checkPreconditions, latestRunFile and discoverBrandTargets stay exported', () => {
    assert.strictEqual('runJourney' in harness, false, 'runJourney export');
    assert.strictEqual('step' in JourneyRun.prototype, false, 'JourneyRun.prototype.step');
    for (const name of ['checkPreconditions', 'latestRunFile', 'discoverBrandTargets']) {
      assert.strictEqual(typeof harness[name], 'function', name);
    }
  });

  test('a JourneyRun keeps no step recorder and writes no steps.log', () => {
    const { run, logDir } = runInTempLogDir();
    try {
      for (const key of ['step', 'steps', 'stepsLog', 'status']) {
        assert.strictEqual(run[key], undefined, key);
      }
      assert.strictEqual(fs.existsSync(path.join(logDir, 'steps.log')), false);
    } finally {
      fs.rmSync(logDir, { recursive: true, force: true });
    }
  });

  test('the harness source imports no steps-log', () => {
    const source = fs.readFileSync(HARNESS_PATH, 'utf8');
    assert.strictEqual(/steps-log/.test(source), false, 'a steps-log mention');
  });

  // --- startServer: ready lines resolve, a fail line rejects at once ---
  test('startServer rejects ready on a failPatterns match, naming the stage, the key and the line', { timeout: 20000 }, async () => {
    const { run, logDir } = runInTempLogDir();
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
      fs.rmSync(logDir, { recursive: true, force: true });
    }
  });

  test('startServer resolves ready when every ready pattern prints and no fail pattern does', { timeout: 20000 }, async () => {
    const { run, logDir } = runInTempLogDir();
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
      fs.rmSync(logDir, { recursive: true, force: true });
    }
  });

  // --- stages that run on plain files ---
  test('finish() removes the temp brand of a complete run', async () => {
    const { run, logDir, tempRoot } = runWithClonedBrand();
    try {
      run.complete = true;
      await run.finish();
      assert.strictEqual(fs.existsSync(tempRoot), false);
    } finally {
      fs.rmSync(tempRoot, { recursive: true, force: true });
      fs.rmSync(logDir, { recursive: true, force: true });
    }
  });

  test('finish() keeps the temp brand of a run that never completed, and names it', async () => {
    const { run, logDir, lines, tempRoot } = runWithClonedBrand();
    try {
      await run.finish();
      assert.strictEqual(fs.existsSync(path.join(run.brandRoot, 'package.json')), true);
      assert.ok(lines.join('\n').includes(`brand kept for inspection: ${run.brandRoot}`));
    } finally {
      fs.rmSync(tempRoot, { recursive: true, force: true });
      fs.rmSync(logDir, { recursive: true, force: true });
    }
  });

  test('finish() keeps the temp brand of a complete run asked to keep it', async () => {
    // The lane turns OMEGA_JOURNEY_KEEP=1 into this option; the harness reads no env for it
    const { run, logDir, tempRoot } = runWithClonedBrand({ keep: true });
    try {
      run.complete = true;
      await run.finish();
      assert.strictEqual(fs.existsSync(path.join(run.brandRoot, 'package.json')), true);
    } finally {
      fs.rmSync(tempRoot, { recursive: true, force: true });
      fs.rmSync(logDir, { recursive: true, force: true });
    }
  });

  test('sampleContent() names the 11 materialized posts of the web target', async () => {
    const { run, logDir, tempRoot } = runWithClonedBrand();
    try {
      const sampleRoot = path.join(run.brandRoot, 'targets', 'web', '.omega', 'sample-content');
      fs.mkdirSync(path.join(sampleRoot, '_posts'), { recursive: true });
      fs.writeFileSync(path.join(sampleRoot, '.gitignore'), '*\n');
      // Rolling dates: the newest post sits ten days back
      for (let i = 0; i < 11; i += 1) {
        fs.writeFileSync(path.join(sampleRoot, '_posts', `${daysAgo(10 + i)}-sample-${i}.md`), '---\n---\n');
      }

      const detail = await run.sampleContent();
      assert.match(detail, new RegExp(`^11 posts, newest ${daysAgo(10)}`));
    } finally {
      fs.rmSync(tempRoot, { recursive: true, force: true });
      fs.rmSync(logDir, { recursive: true, force: true });
    }
  });

  test('sampleContent() throws when the web target materialized no post', async () => {
    const { run, logDir, tempRoot } = runWithClonedBrand();
    try {
      const sampleRoot = path.join(run.brandRoot, 'targets', 'web', '.omega', 'sample-content');
      fs.mkdirSync(path.join(sampleRoot, '_posts'), { recursive: true });
      fs.writeFileSync(path.join(sampleRoot, '.gitignore'), '*\n');

      await assert.rejects(run.sampleContent(), { message: /expected 11 sample posts, found 0/ });
    } finally {
      fs.rmSync(tempRoot, { recursive: true, force: true });
      fs.rmSync(logDir, { recursive: true, force: true });
    }
  });
});
