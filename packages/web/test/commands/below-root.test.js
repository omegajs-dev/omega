/**
 * A web target's verbs typed in a folder below its root: they act on the target
 * and write nothing where they were typed. Each case runs the real `bin/omega`
 * in a staged temp target, as its own process.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, marked, totals, fileBlock, run, describeRun, verbEnv, runTestVerb, VERB_TIMEOUT, VERB_CASE_TIMEOUT } = require('@omega.js/web/test');
const { webTarget, WEB } = require('../lib/web-target.js');

const BIN = path.join(WEB, 'bin', 'omega');

const suite = (name) => `const { test } = require('@omega.js/web/test');

test(${JSON.stringify(name)}, () => {});
`;

describe('a web target\'s command typed below its root', () => {
  test('omega test typed in test/ builds and tests the target, and writes nothing where it was typed', { timeout: VERB_CASE_TIMEOUT }, async () => {
    const dir = webTarget({ 'test/home.test.js': suite('home'), 'test/build/other.test.js': suite('other') });
    const result = await runTestVerb(BIN, path.join(dir, 'test'), [], { timeout: VERB_TIMEOUT });

    assert.strictEqual(result.status, 0, result.output);
    for (const name of ['home', 'other']) assert.ok(marked(result.output, '✓', name), result.output);
    // The target's own scaffold lands beside them: its smoke suite, its hook and their README
    assert.deepStrictEqual(fs.readdirSync(path.join(dir, 'test')).sort(), ['README.md', '_init.js', 'build', 'home.test.js', 'smoke.test.js'], result.output);
    assert.ok(fs.existsSync(path.join(dir, 'dist', 'index.html')), result.output);
  });

  test('omega test <file> typed in test/ runs that file, and the run prints it as typed from there', { timeout: VERB_CASE_TIMEOUT }, async () => {
    const dir = webTarget({ 'test/home.test.js': suite('home'), 'test/build/other.test.js': suite('other') });
    const result = await runTestVerb(BIN, path.join(dir, 'test'), ['home.test.js'], { timeout: VERB_TIMEOUT });

    assert.strictEqual(result.status, 0, result.output);
    assert.deepStrictEqual(totals(result.output), { passed: 1, failed: 0 }, result.output);
    assert.ok(marked(fileBlock(result.output, 'home.test.js'), '✓', 'home'), result.output);
    assert.strictEqual(fs.existsSync(path.join(dir, 'test', 'config')), false, `no target was scaffolded in test/\n${result.output}`);
  });

  test('omega customize --list typed in src/ prints the list, each file spelled from there', () => {
    const dir = webTarget({ 'src/_data/.gitkeep': '' });
    const list = (cwd) => {
      const out = run(process.execPath, [BIN, 'customize', '--list'], { cwd, env: verbEnv({ NO_COLOR: '1' }) });
      assert.strictEqual(out.status, 0, describeRun(out));
      return out.stdout;
    };

    assert.match(list(dir), /(^|\s)src\/_includes\//m);
    const below = list(path.join(dir, 'src'));
    assert.match(below, /(^|\s)_includes\//m);
    assert.doesNotMatch(below, /(^|\s)src\/_includes\//m);
  });
});
