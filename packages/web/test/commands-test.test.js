/**
 * `omega test` on a web target: one production build, then the kit's runner in
 * the target, the scaffolded smoke suite among its files. Each run is the real
 * verb (`dist/cli-run.js test`) in a staged temp target, as its own process.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { stripVTControlCharacters } = require('node:util');
const { describe, test, before, mkTmp, marked, totals, verbEnv, runTestVerb, SPAWN_DEADLINE, VERB_DEADLINE } = require('@omega.js/web/test');
const { webTarget, CLI_RUN } = require('./lib/web-target.js');
const { FANOUT_ENV, UNMATCHED_ENV } = require('../dist/vendor/devkit/test/scope.js');

const SMOKE = [
  'the build wrote pages',
  '404.html renders through the theme root layout',
  "the manifest's js.main bundle exists",
  'every internal link resolves',
  'the built output audits clean',
];
const HOME_CASE = 'the home page was built';
const OTHER_CASE = 'the other suite runs';

// One small suite of the framework's own, as a path read against its test/, and its one case.
const FRAMEWORK_SUITE = 'scaffold-em-dash.test.js';
const FRAMEWORK_CASE = 'no scaffold file carries an em dash';

// A project suite as a brand writes one: it records the environment it saw and
// whether the hook's setup had run, and passes only once the build wrote the home page.
const HOME_SUITE = `const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { test } = require('@omega.js/web/test');

const ROOT = path.join(__dirname, '..', '..');

test(${JSON.stringify(HOME_CASE)}, () => {
  const init = fs.existsSync(path.join(ROOT, 'init-seen.txt'));
  fs.appendFileSync(path.join(ROOT, 'env-seen.txt'), \`\${process.env.OMEGA_ENVIRONMENT} init:\${init}\\n\`);
  assert.ok(fs.existsSync(path.join(ROOT, 'dist', 'index.html')));
});
`;

const OTHER_SUITE = `const { test } = require('@omega.js/web/test');

test(${JSON.stringify(OTHER_CASE)}, () => {});
`;

// A suite that records the TEST_EXTENDED_MODE it saw beside the target.
const EXTENDED_SUITE = `const fs = require('node:fs');
const path = require('node:path');
const { test } = require('@omega.js/web/test');

test('the run is extended', () => {
  fs.writeFileSync(path.join(__dirname, '..', '..', 'extended-seen.txt'), String(process.env.TEST_EXTENDED_MODE));
});
`;

// The signal a brand-root run sets on every target run it forwards.
const FANOUT = { [FANOUT_ENV]: '1' };

// A project _init.js as the scaffold writes one, an ES module: its setup records each run beside the target.
const INIT_HOOK = `import fs from 'node:fs';
import path from 'node:path';

export default () => ({
  async setup() {
    fs.appendFileSync(path.join(import.meta.dirname, '..', 'init-seen.txt'), 'setup\\n');
  },
});
`;

// The verb leading its own process group, with no runner context, CI flag or environment name of this one's, plus `env`.
const runVerb = (dir, args, deadline = VERB_DEADLINE, env = {}) => runTestVerb(CLI_RUN, dir, args, { env: verbEnv(env), deadline });

const readText = (file) => (fs.existsSync(file) ? stripVTControlCharacters(fs.readFileSync(file, 'utf8')) : null);

describe('omega test on a web target', () => {
  let green;

  // One green target with a project suite and a hook, run once; its cases read the one run.
  before(async () => {
    const dir = webTarget({ 'test/build/home.test.js': HOME_SUITE, 'test/_init.js': INIT_HOOK });
    green = {
      dir,
      run: await runVerb(dir, []),
      log: () => readText(path.join(dir, 'logs', 'test.log')),
      envSeen: () => readText(path.join(dir, 'env-seen.txt')),
      initSeen: () => readText(path.join(dir, 'init-seen.txt')),
    };
  }, { timeout: VERB_DEADLINE });

  test('a target builds first, then the kit runs the scaffolded smoke suite and the project suites', () => {
    const { run: result } = green;
    assert.strictEqual(result.status, 0, result.output);
    for (const name of [...SMOKE, HOME_CASE]) assert.ok(marked(result.output, '✓', name), `${name} passed\n${result.output}`);
    assert.deepStrictEqual(totals(result.output), { passed: 6, failed: 0 }, result.output);
  });

  test('the runner\'s results land in logs/test.log', () => {
    const log = green.log();
    assert.notStrictEqual(log, null, 'logs/test.log exists');
    assert.ok(marked(log, '✓', HOME_CASE), log);
    assert.deepStrictEqual(totals(log), { passed: 6, failed: 0 }, log);
  });

  test('a project suite reads OMEGA_ENVIRONMENT as testing, after the hook\'s setup ran once', () => {
    assert.strictEqual(green.envSeen(), 'testing init:true\n', green.run.output);
    assert.strictEqual(green.initSeen(), 'setup\n', green.run.output);
  });

  test('a path still builds, then runs only that path\'s suites', { timeout: VERB_DEADLINE }, async () => {
    const dir = webTarget({ 'test/build/home.test.js': HOME_SUITE, 'test/pages/other.test.js': OTHER_SUITE });
    const result = await runVerb(dir, ['build/home.test.js']);

    assert.strictEqual(result.status, 0, result.output);
    assert.ok(marked(result.output, '✓', HOME_CASE), result.output);
    assert.ok(!result.output.includes(OTHER_CASE), result.output);
    for (const name of SMOKE) assert.ok(!result.output.includes(name), `${name} did not run\n${result.output}`);
    assert.deepStrictEqual(totals(result.output), { passed: 1, failed: 0 }, result.output);
  });

  test('a prefix word, a retired runner flag, an unknown --scope or a --target is refused by name with what replaced it, and nothing runs', async () => {
    const dir = webTarget({ 'test/build/home.test.js': HOME_SUITE });
    // The verb reads devkit's one reader, whose suite holds every word and flag; one of each proves the wiring.
    const refused = [
      ['--layer=build', ['--layer', '--target', '--scope', '--filter']],
      ['web:', ['web:', '--scope']],
      ['--scope=other', ['--scope', 'brand', 'framework', 'all']],
      ['--target=web', ['--target', 'brand root']],
    ];

    for (const [arg, names] of refused) {
      // A refusal comes before any work, so the run's own spawn deadline is its bound.
      const result = await runVerb(dir, [arg], SPAWN_DEADLINE);
      assert.strictEqual(result.status, 1, `${arg} is refused\n${result.output}`);
      for (const name of names) assert.ok(result.output.includes(name), `the ${arg} refusal names ${name}\n${result.output}`);
      assert.ok(!fs.existsSync(path.join(dir, 'dist')), `${arg} built nothing`);
      assert.ok(!fs.existsSync(path.join(dir, 'env-seen.txt')), `${arg} ran no suite`);
    }
  });

  test('--scope=framework with a path builds, then runs only that framework file, never the target\'s own suites', { timeout: VERB_DEADLINE }, async () => {
    const dir = webTarget({ 'test/build/home.test.js': HOME_SUITE });
    const result = await runVerb(dir, ['--scope=framework', FRAMEWORK_SUITE]);

    assert.strictEqual(result.status, 0, result.output);
    assert.ok(marked(result.output, '✓', FRAMEWORK_CASE), result.output);
    assert.ok(!fs.existsSync(path.join(dir, 'env-seen.txt')), `the target's own suite never ran\n${result.output}`);
    for (const name of SMOKE) assert.ok(!result.output.includes(name), `${name} did not run\n${result.output}`);
    assert.deepStrictEqual(totals(result.output), { passed: 1, failed: 0 }, result.output);
  });

  test('every --lane is refused, since web owns no lane runner, and nothing runs', async () => {
    const dir = webTarget({ 'test/build/home.test.js': HOME_SUITE });
    const result = await runVerb(dir, ['--lane=stripe-live'], SPAWN_DEADLINE);

    assert.strictEqual(result.status, 1, result.output);
    assert.ok(result.output.includes('Unknown lane "stripe-live" (lanes: none declared)'), result.output);
    assert.ok(!fs.existsSync(path.join(dir, 'dist')), 'nothing built');
    assert.ok(!fs.existsSync(path.join(dir, 'env-seen.txt')), 'no suite ran');
  });

  test('a path that names no suite in the target fails naming it, before the build', { timeout: VERB_DEADLINE }, async () => {
    const dir = webTarget({ 'test/build/home.test.js': HOME_SUITE });
    const result = await runVerb(dir, ['test/nope.test.js']);

    assert.strictEqual(result.status, 1, result.output);
    assert.ok(result.output.includes('test/nope.test.js'), `the run names the path\n${result.output}`);
    assert.ok(!fs.existsSync(path.join(dir, 'dist')), 'nothing built');
    assert.ok(!fs.existsSync(path.join(dir, 'env-seen.txt')), 'no suite ran');
  });

  test('under a brand fan-out, a scope word is refused like anywhere else: exit 1, and nothing builds', async () => {
    const dir = webTarget({ 'test/build/home.test.js': HOME_SUITE });

    for (const word of ['framework:', 'full:', 'web:']) {
      const result = await runVerb(dir, [word], SPAWN_DEADLINE, FANOUT);
      assert.strictEqual(result.status, 1, `${word}\n${result.output}`);
      assert.ok(!fs.existsSync(path.join(dir, 'dist')), `${word} built nothing`);
    }
  });

  test('under a brand fan-out, forwarded paths this target does not carry are a miss before the build, each named to the brand', async () => {
    const dir = webTarget({ 'test/build/home.test.js': HOME_SUITE });
    const unmatched = path.join(mkTmp('omega-web-unmatched-'), 'unmatched');
    const result = await runVerb(dir, ['routes/general', 'test/nope.test.js'], SPAWN_DEADLINE, { ...FANOUT, [UNMATCHED_ENV]: unmatched });

    assert.strictEqual(result.status, 3, result.output);
    for (const each of ['routes/general', 'test/nope.test.js']) assert.ok(result.output.includes(`No test file matches "${each}".`), result.output);
    assert.ok(!fs.existsSync(path.join(dir, 'dist')), 'nothing built');
    assert.strictEqual(readText(unmatched), '"routes/general"\n"test/nope.test.js"\n');
  });

  test('under a brand fan-out, of the forwarded paths only those this target carries run, and the rest are named to the brand', { timeout: VERB_DEADLINE }, async () => {
    const dir = webTarget({ 'test/build/home.test.js': HOME_SUITE, 'test/pages/other.test.js': OTHER_SUITE });
    const unmatched = path.join(mkTmp('omega-web-unmatched-'), 'unmatched');
    const result = await runVerb(dir, ['routes/general', 'build/home.test.js'], VERB_DEADLINE, { ...FANOUT, [UNMATCHED_ENV]: unmatched });

    assert.strictEqual(result.status, 0, result.output);
    assert.ok(marked(result.output, '✓', HOME_CASE), result.output);
    assert.deepStrictEqual(totals(result.output), { passed: 1, failed: 0 }, result.output);
    assert.ok(result.output.includes('No test file matches "routes/general".'), result.output);
    assert.strictEqual(readText(unmatched), '"routes/general"\n');
  });

  test('under a brand fan-out, a --filter that matches no case builds, then answers the no-match code 3', { timeout: VERB_DEADLINE }, async () => {
    const dir = webTarget({ 'test/build/home.test.js': HOME_SUITE });
    const result = await runVerb(dir, ['--filter=no such case'], VERB_DEADLINE, FANOUT);

    assert.ok(result.output.includes('No case matches no such case'), result.output);
    assert.ok(fs.existsSync(path.join(dir, 'dist', 'index.html')), 'the build ran first');
    assert.strictEqual(result.status, 3, result.output);
  });

  test('--extended warns under the shared headline, and every suite reads TEST_EXTENDED_MODE as true', { timeout: VERB_DEADLINE }, async () => {
    const dir = webTarget({ 'test/build/extended.test.js': EXTENDED_SUITE });
    const result = await runVerb(dir, ['--extended', 'build/extended.test.js']);

    assert.strictEqual(result.status, 0, result.output);
    assert.ok(result.output.includes('WARNING: TEST_EXTENDED_MODE IS TRUE'), result.output);
    assert.ok(result.output.includes('Suites call REAL external services instead of skipping them.'), result.output);
    assert.strictEqual(readText(path.join(dir, 'extended-seen.txt')), 'true', result.output);
  });

  test('a project _init.js that throws names the file, runs no case, and exits 1', { timeout: VERB_DEADLINE }, async () => {
    const dir = webTarget({
      'test/_init.js': "throw new Error('the init hook exploded');\nexport default () => ({});\n",
      'test/build/home.test.js': HOME_SUITE,
    });
    const result = await runVerb(dir, []);

    assert.ok(result.output.includes(path.join('test', '_init.js')), result.output);
    assert.ok(!fs.existsSync(path.join(dir, 'env-seen.txt')), 'the project case never ran');
    for (const name of SMOKE) assert.ok(!marked(result.output, '✓', name), `${name} never ran\n${result.output}`);
    assert.strictEqual(result.status, 1, result.output);
  });

  test('a target whose build fails exits 1 and runs no suite', async () => {
    const dir = webTarget({
      'config/omega.json5': `{
  brand: { id: 'fixture', name: 'Fixture', url: 'https://fixture.example.com', description: 'A fixture brand.' },
  notAConfigKey: true,
  targets: { web: { type: 'web' } },
}`,
      'test/build/home.test.js': HOME_SUITE,
    });
    const result = await runVerb(dir, []);

    assert.ok(result.output.includes('notAConfigKey'), result.output);
    assert.ok(!fs.existsSync(path.join(dir, 'env-seen.txt')), 'the project case never ran');
    assert.strictEqual(result.status, 1, result.output);
  });
});
