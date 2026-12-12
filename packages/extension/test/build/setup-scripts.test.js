// Build-layer tests for ensure-target's package.json write: it keeps the trailing
// newline npm writes, and rewrites the file only when its content changed, so a
// build never fights the consumer's lint hook or editor over it.
// setupScripts defaults to the cwd project, so each test stages a temp project,
// chdirs into it, and requires the command fresh (utils/package-project.js).

const path = require('path');
const fs   = require('fs');
const assert = require('node:assert/strict');
const { describe, test, steps } = require('@omega.js/extension/test');
const { verbScripts } = require('../../dist/vendor/devkit/verb-scripts.js');
const { writeJson } = require('../../dist/vendor/devkit/write-json.js');
const { SRC, stageProject, inProject } = require('../../dist/test/utils/package-project.js');

const SETUP_PATH = path.join(SRC, 'commands', 'lib', 'ensure-target.js');

const CONSUMER_PKG = {
  name: 'staged-ext',
  version: '3.1.4',
  scripts: { start: 'echo consumer' },
  devDependencies: { '@omega.js/extension': '^0.1.0' },
};

// Stage a temp consumer project holding `pkg`, written the way npm writes it.
function stageConsumer(pkg) {
  const tmp = stageProject();
  writeJson(path.join(tmp, 'package.json'), pkg);
  return tmp;
}

describe('ensure-target: the consumer package.json write', () => {
  const step = steps();

  test('the written package.json ends with exactly one trailing newline (#572)', step(async () => {
    const tmp = stageConsumer(CONSUMER_PKG);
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
        assert.ok(contents.includes('\n  "name": "staged-ext"'), `expected ${JSON.stringify(contents)} to include ${JSON.stringify('\n  "name": "staged-ext"')}`);
      }, SETUP_PATH);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }));

  test('an unchanged package.json is not rewritten (#572)', step(async () => {
    const tmp = stageConsumer(CONSUMER_PKG);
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
      }, SETUP_PATH);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }));

  test('the license is seeded once and a brand\'s own is kept (#884)', step(async () => {
    // AMO wants a license on the version that CREATES a listing, and the
    // Firefox lane reads it right here. UNLICENSED is npm's word for
    // closed-source commercial code, which every OMEGA target starts as.
    const fresh = stageConsumer(CONSUMER_PKG);
    const declared = stageConsumer({ ...CONSUMER_PKG, license: 'MIT' });

    try {
      await inProject(fresh, async (setup) => {
        setup.setupScripts();
        assert.strictEqual(JSON.parse(fs.readFileSync(path.join(fresh, 'package.json'), 'utf8')).license, 'UNLICENSED');
      }, SETUP_PATH);

      // Licensing is the brand's call: a stated license is never rewritten
      await inProject(declared, async (setup) => {
        setup.setupScripts();
        assert.strictEqual(JSON.parse(fs.readFileSync(path.join(declared, 'package.json'), 'utf8')).license, 'MIT');
      }, SETUP_PATH);
    } finally {
      fs.rmSync(fresh, { recursive: true, force: true });
      fs.rmSync(declared, { recursive: true, force: true });
    }
  }));

  test('a package.json that DID change is written (#572)', step(async () => {
    const tmp = stageConsumer(CONSUMER_PKG);
    const pkgPath = path.join(tmp, 'package.json');

    try {
      await inProject(tmp, async (setup) => {
        setup.setupScripts();

        // A consumer edit setup has to heal: the skip is content-based, not a latch
        const drifted = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
        drifted.scripts.build = 'echo hand-edited';
        writeJson(pkgPath, drifted);

        setup.setupScripts();

        const healed = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
        assert.strictEqual(healed.scripts.build, 'omega build');
        assert.strictEqual(fs.readFileSync(pkgPath, 'utf8').endsWith('}\n'), true);
      }, SETUP_PATH);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }));

  test('the verb scripts derive from the verb table, `start` among them', step(async () => {
    const tmp = stageConsumer(CONSUMER_PKG);

    try {
      await inProject(tmp, async (setup) => {
        setup.setupScripts();

        const { scripts } = JSON.parse(fs.readFileSync(path.join(tmp, 'package.json'), 'utf8'));
        const derived = verbScripts('@omega.js/extension');
        for (const [verb, command] of Object.entries(derived)) {
          assert.strictEqual(scripts[verb], command);
        }
        assert.strictEqual(scripts.start, 'omega dev');
        assert.strictEqual(scripts.gulp, 'gulp');

        // No verb script is typed by hand: the manifest declares only what the table cannot derive
        const declared = require(path.join(SRC, '..', 'package.json')).projectScripts;
        assert.deepStrictEqual(Object.keys(declared).filter((key) => key in derived), []);
      }, SETUP_PATH);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }));

  test('a target still carrying the `npx omega` spelling heals to the bare verb (#748)', step(async () => {
    // Package scripts spell the verb bare, web's form: the `npx` prefix
    // is redundant inside a script (npm puts node_modules/.bin on the
    // path) and stays canonical only for docs and the terminal. Every
    // framework-owned key is rewritten on the next verb's ensure pass.
    const tmp = stageConsumer({
      ...CONSUMER_PKG,
      scripts: { ...CONSUMER_PKG.scripts, test: 'npx omega test', lint: 'npx eslint .' },
    });
    const pkgPath = path.join(tmp, 'package.json');

    try {
      await inProject(tmp, async (setup) => {
        setup.setupScripts();

        const healed = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
        assert.strictEqual(healed.scripts.test, 'omega test');
        assert.strictEqual(healed.scripts.build.includes('npx omega'), false);
        assert.strictEqual(healed.scripts.lint, 'npx eslint .');

        // Converged: the second pass writes nothing at all
        const afterFirst = fs.readFileSync(pkgPath, 'utf8');
        const past = new Date(Date.now() - 60000);
        fs.utimesSync(pkgPath, past, past);

        setup.setupScripts();

        assert.strictEqual(Math.round(fs.statSync(pkgPath).mtimeMs), Math.round(past.getTime()));
        assert.strictEqual(fs.readFileSync(pkgPath, 'utf8'), afterFirst);
      }, SETUP_PATH);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }));
});
