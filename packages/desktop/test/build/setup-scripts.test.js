// Build-layer tests for ensure-target's package.json write, which runs on EVERY
// verb: it keeps npm's trailing newline and writes only when the content changed.
// setupScripts defaults to the cwd project, so each test stages a temp project,
// chdirs into it, and requires the module fresh.

const path = require('path');
const fs   = require('fs');
const os   = require('os');
const assert = require('node:assert/strict');
const { describe, test, steps } = require('@omega.js/desktop/test');
const { verbScripts } = require('../../dist/vendor/devkit/verb-scripts.js');

const SRC        = path.join(__dirname, '..', '..', 'dist');
const SETUP_PATH = path.join(SRC, 'commands', 'lib', 'ensure-target.js');

const CONSUMER_PKG = {
  name: 'staged-app',
  version: '3.1.4',
  scripts: { start: 'echo consumer' },
  devDependencies: { '@omega.js/desktop': '^0.1.0' },
};

// Stage a temp consumer project holding `pkg`, written the way npm writes it.
function stageProject(pkg) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-setup-scripts-'));
  fs.writeFileSync(path.join(tmp, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`);
  return tmp;
}

// Run `fn(setup)` with cwd pinned to `dir` and the command module loaded fresh. The
// process has one cwd and the command reads it with no root in its place, so it is borrowed.
async function inProject(dir, fn) {
  const oldCwd = process.cwd();
  const flush = () => {
    for (const key of Object.keys(require.cache)) {
      if (key.startsWith(SRC + path.sep)) delete require.cache[key];
    }
  };

  flush();
  try {
    process.chdir(dir);
    return await fn(require(SETUP_PATH));
  } finally {
    process.chdir(oldCwd);
    flush();
  }
}

describe('ensure-target: the consumer package.json write', () => {
  const step = steps();

  test('the written package.json ends with exactly one trailing newline (#590)', step(async () => {
    const tmp = stageProject(CONSUMER_PKG);
    const pkgPath = path.join(tmp, 'package.json');

    try {
      await inProject(tmp, async (setup) => {
        setup.setupScripts();

        const contents = fs.readFileSync(pkgPath, 'utf8');
        assert.strictEqual(contents.endsWith('}\n'), true);
        assert.strictEqual(contents.endsWith('}\n\n'), false);

        // The framework's project scripts landed, npm's own 2-space shape kept
        const written = JSON.parse(contents);
        assert.strictEqual(written.scripts.build, 'omega build');
        assert.strictEqual(written.private, true);
        // Every OMEGA target states its license when it states none of its
        // own: npm's word for closed-source commercial code
        assert.strictEqual(written.license, 'UNLICENSED');
        assert.strictEqual(written.main, 'dist/main.bundle.js');
        assert.ok(contents.includes('\n  "name": "staged-app"'), `expected ${JSON.stringify(contents)} to include ${JSON.stringify('\n  "name": "staged-app"')}`);
      });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }));

  test('an unchanged package.json is not rewritten (#590)', step(async () => {
    const tmp = stageProject(CONSUMER_PKG);
    const pkgPath = path.join(tmp, 'package.json');

    try {
      await inProject(tmp, async (setup) => {
        setup.setupScripts();
        const afterFirst = fs.readFileSync(pkgPath, 'utf8');

        // Backdate the file: a second setup that writes shows up as a new mtime
        const past = new Date(Date.now() - 60000);
        fs.utimesSync(pkgPath, past, past);

        setup.setupScripts();

        assert.strictEqual(Math.round(fs.statSync(pkgPath).mtimeMs), Math.round(past.getTime()));
        assert.strictEqual(fs.readFileSync(pkgPath, 'utf8'), afterFirst);
      });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }));

  test('a package.json that DID change is written (#590)', step(async () => {
    const tmp = stageProject(CONSUMER_PKG);
    const pkgPath = path.join(tmp, 'package.json');

    try {
      await inProject(tmp, async (setup) => {
        setup.setupScripts();

        // A consumer edit setup has to heal: the skip is content-based, not a latch
        const drifted = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
        drifted.scripts.build = 'echo hand-edited';
        fs.writeFileSync(pkgPath, `${JSON.stringify(drifted, null, 2)}\n`);

        setup.setupScripts();

        const healed = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
        assert.strictEqual(healed.scripts.build, 'omega build');
        assert.strictEqual(fs.readFileSync(pkgPath, 'utf8').endsWith('}\n'), true);
      });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }));

  test('the verb scripts derive from the verb table, `start` among them', step(async () => {
    const tmp = stageProject(CONSUMER_PKG);

    try {
      await inProject(tmp, async (setup) => {
        setup.setupScripts();

        const { scripts } = JSON.parse(fs.readFileSync(path.join(tmp, 'package.json'), 'utf8'));
        const derived = verbScripts('@omega.js/desktop');
        for (const [verb, command] of Object.entries(derived)) {
          assert.strictEqual(scripts[verb], command);
        }
        assert.strictEqual(scripts.start, 'omega dev');
        assert.strictEqual(scripts.gulp, 'gulp');

        // No verb script is typed by hand: the manifest declares only what the table cannot derive
        const declared = require(path.join(SRC, '..', 'package.json')).projectScripts;
        assert.deepStrictEqual(Object.keys(declared).filter((key) => key in derived), []);
      });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }));

  test('a target still carrying the `npx omega` spelling heals to the bare verb (#748)', step(async () => {
    // Package scripts spell the verb bare, web's form: the `npx` prefix
    // is redundant inside a script (npm puts node_modules/.bin on the
    // path) and stays canonical only for docs and the terminal. Every
    // framework-owned key is rewritten on the next verb's ensure pass.
    const tmp = stageProject({
      ...CONSUMER_PKG,
      scripts: { ...CONSUMER_PKG.scripts, build: 'npx omega build', test: 'npx omega test', lint: 'npx eslint .' },
    });
    const pkgPath = path.join(tmp, 'package.json');

    try {
      await inProject(tmp, async (setup) => {
        setup.setupScripts();

        const healed = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
        assert.strictEqual(healed.scripts.build, 'omega build');
        assert.strictEqual(healed.scripts.test, 'omega test');
        assert.strictEqual(healed.scripts.lint, 'npx eslint .');

        // Converged: the second pass writes nothing at all
        const afterFirst = fs.readFileSync(pkgPath, 'utf8');
        const past = new Date(Date.now() - 60000);
        fs.utimesSync(pkgPath, past, past);

        setup.setupScripts();

        assert.strictEqual(Math.round(fs.statSync(pkgPath).mtimeMs), Math.round(past.getTime()));
        assert.strictEqual(fs.readFileSync(pkgPath, 'utf8'), afterFirst);
      });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }));
});
