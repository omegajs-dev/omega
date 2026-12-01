/**
 * The test/_init.js contract: an ES module whose default export is a factory
 * taking `{ projectRoot, ...factoryArgs }`, whose `setup` runs once per root,
 * in root order, and an InitHookError naming the file for every way a hook can
 * break, a `module.exports` hook included. Every scaffold and brand
 * `test/_init.js` in this repo loads through the same loader.
 */
const fs = require('node:fs');
const path = require('node:path');
const defineCases = require('../../src/test/define-cases.js');
const { loadInitHooks, runInitSetups, InitHookError } = require('../../src/test/init-hooks.js');
const { fixtureDir, tempPath, removeAll, runScenario, takeFile } = require('./_fixtures/helpers.js');

const PROJECT_ROOT = fixtureDir('init');
const REPO = path.join(__dirname, '..', '..', '..', '..');
const root = (name) => ({ dir: fixtureDir(path.join('init', name)), label: name });
const hookFile = (name) => path.join(fixtureDir(path.join('init', name)), '_init.js');

// A wrong-form refusal holds the file and the ES module form it must take.
function expectRefusal(ctx, error, file) {
  ctx.expect(error).toBeInstanceOf(InitHookError);
  ctx.expect(error.file).toBe(file);
  ctx.expect(error.message).toContain(file);
  ctx.expect(error.message).toContain('export default');
}

// The test/ folder each framework scaffolds into a new target.
const SCAFFOLD_TEST_DIRS = [
  'packages/backend/src/defaults/test',
  'packages/desktop/src/defaults/test',
  'packages/extension/src/defaults/test',
  'packages/web/scaffold/test',
];

// Every brand target's test/ folder that carries an _init.js.
function brandTestDirs() {
  const dirs = [];
  const brands = path.join(REPO, 'brands');
  for (const brand of fs.readdirSync(brands)) {
    const targets = path.join(brands, brand, 'targets');
    if (!fs.existsSync(targets)) continue;
    for (const target of fs.readdirSync(targets)) {
      const dir = path.join(targets, target, 'test');
      if (fs.existsSync(path.join(dir, '_init.js'))) dirs.push(path.relative(REPO, dir));
    }
  }
  return dirs;
}

// The rejection reason of a run, or null when it resolved.
function rejectionOf(promise) {
  return promise.then(() => null, (error) => error);
}

module.exports = defineCases({
  type: 'group',
  description: 'init hooks',
  tests: [
    {
      name: 'case-41 a root with no _init.js resolves to an empty list',
      async run(ctx) {
        const dir = tempPath('no-init');
        fs.mkdirSync(dir, { recursive: true });
        try {
          const hooks = await runInitSetups([{ dir, label: 'project' }], dir);
          ctx.expect(hooks).toEqual([]);
        } finally {
          removeAll(dir);
        }
      },
    },
    {
      name: 'case-42 a valid hook gets projectRoot plus factoryArgs, and setup runs once with the setupContext keys',
      async run(ctx) {
        const record = [];
        const hooks = await runInitSetups([root('valid')], PROJECT_ROOT, {
          factoryArgs: { record, flavor: 'vanilla' },
          setupContext: async () => ({ emulator: 'ready' }),
        });

        ctx.expect(hooks.length).toBe(1);
        ctx.expect(hooks[0].file).toBe(hookFile('valid'));
        ctx.expect(record).toEqual([
          { step: 'factory', keys: ['flavor', 'projectRoot', 'record'], projectRoot: PROJECT_ROOT, flavor: 'vanilla' },
          { step: 'setup', keys: ['emulator', 'projectRoot'], projectRoot: PROJECT_ROOT, emulator: 'ready' },
        ]);
      },
    },
    {
      name: 'case-43 an _init.js that throws on load rejects with an InitHookError naming the file',
      async run(ctx) {
        const error = await rejectionOf(runInitSetups([root('throws-on-load')], PROJECT_ROOT));

        ctx.expect(error).toBeInstanceOf(InitHookError);
        ctx.expect(error.file).toBe(hookFile('throws-on-load'));
      },
    },
    {
      name: 'a module.exports _init.js rejects with an InitHookError naming the file and the ES module form',
      async run(ctx) {
        const error = await rejectionOf(runInitSetups([root('commonjs')], PROJECT_ROOT));

        expectRefusal(ctx, error, hookFile('commonjs'));
        ctx.expect(error.message).toContain('export default (...) => ({ ... })');
        ctx.expect(error.message, 'the hint never names an async factory').not.toContain('async');
      },
    },
    {
      name: 'a default export that is not a function gets the same refusal',
      async run(ctx) {
        const error = await rejectionOf(runInitSetups([root('non-function')], PROJECT_ROOT));

        expectRefusal(ctx, error, hookFile('non-function'));
      },
    },
    {
      name: 'case-44 a factory returning undefined rejects with an InitHookError',
      async run(ctx) {
        const error = await rejectionOf(runInitSetups([root('returns-undefined')], PROJECT_ROOT));

        ctx.expect(error).toBeInstanceOf(InitHookError);
        ctx.expect(error.file).toBe(hookFile('returns-undefined'));
      },
    },
    {
      name: 'an async factory rejects with an InitHookError saying it returned a promise, and setup never runs',
      async run(ctx) {
        const record = [];
        const error = await rejectionOf(runInitSetups([root('async-factory')], PROJECT_ROOT, { factoryArgs: { record } }));

        ctx.expect(error).toBeInstanceOf(InitHookError);
        ctx.expect(error.file).toBe(hookFile('async-factory'));
        ctx.expect(error.message).toContain(hookFile('async-factory'));
        ctx.expect(error.message).toContain('returned a promise');
        ctx.expect(record).toEqual([]);
      },
    },
    {
      name: 'case-45 a setup that rejects gives an InitHookError carrying the cause',
      async run(ctx) {
        const error = await rejectionOf(runInitSetups([root('setup-rejects')], PROJECT_ROOT));

        ctx.expect(error).toBeInstanceOf(InitHookError);
        ctx.expect(error.file).toBe(hookFile('setup-rejects'));
        ctx.expect(error.message).toContain(hookFile('setup-rejects'));
        ctx.expect(error.message).toContain('setup rejected boom');
      },
    },
    {
      name: 'case-46 two roots run their setups in root order',
      async run(ctx) {
        const forward = [];
        await runInitSetups([root('order-first'), root('order-second')], PROJECT_ROOT, { factoryArgs: { record: forward } });
        ctx.expect(forward).toEqual(['first', 'second']);

        const reverse = [];
        await runInitSetups([root('order-second'), root('order-first')], PROJECT_ROOT, { factoryArgs: { record: reverse } });
        ctx.expect(reverse).toEqual(['second', 'first']);
      },
    },
    {
      name: 'setupContext runs once, before the setups, whether or not any hook has a setup',
      async run(ctx) {
        const none = [];
        await runInitSetups([root('no-setup')], PROJECT_ROOT, {
          setupContext: async ({ hooks }) => {
            none.push(hooks.length);
            return {};
          },
        });
        ctx.expect(none).toEqual([1]);

        const record = [];
        await runInitSetups([root('order-first'), root('order-second')], PROJECT_ROOT, {
          factoryArgs: { record },
          setupContext: async () => {
            record.push('context');
            return {};
          },
        });
        ctx.expect(record).toEqual(['context', 'first', 'second']);
      },
    },
    {
      name: 'an ES module _init.js setup runs once before the suites on a desktop and an extension run',
      run(ctx) {
        for (const framework of ['desktop', 'extension']) {
          const out = tempPath(`init-setup-${framework}.txt`);
          const { result, error, output } = runScenario('init-setup', framework, { env: { FIXTURE_OUT: out } });
          const marker = takeFile(out);

          ctx.expect(error, `${framework}: ${output}`).toBeNull();
          ctx.expect(result.passed, `${framework}: both suites read the marker`).toBe(2);
          ctx.expect(result.failed, framework).toBe(0);
          ctx.expect(marker, `${framework}: setup ran once`).toBe('setup\n');
        }
      },
    },
    {
      name: 'every scaffold and brand test/_init.js in this repo loads through the loader',
      run(ctx) {
        const brandDirs = brandTestDirs();
        ctx.expect(brandDirs.length > 0, 'the brand targets carry _init.js files').toBe(true);

        for (const rel of [...SCAFFOLD_TEST_DIRS, ...brandDirs]) {
          const dir = path.join(REPO, rel);
          let hooks = null;
          let failure = null;
          try {
            hooks = loadInitHooks([{ dir, label: 'project' }], { projectRoot: path.dirname(dir), factoryArgs: { config: {} } });
          } catch (e) {
            failure = e;
          }

          ctx.expect(failure && failure.message, rel).toBeNull();
          ctx.expect(hooks.map((hook) => hook.file), rel).toEqual([path.join(dir, '_init.js')]);
        }
      },
    },
  ],
});
