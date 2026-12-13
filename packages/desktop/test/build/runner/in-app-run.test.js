// Desktop in-app suites end to end: each fixture under `_in-app/` runs as a child kit
// run inside this run's environment (its facts included), launching a real app per
// inApp call, and the case reads what the kit printed for it.

const path = require('node:path');
const assert = require('node:assert/strict');
const {
  describe, test, before, mkTmp, writeLinkedTree, runKitFixture, marked, fileBlock, failureOf,
} = require('@omega.js/desktop/test');
const { readRunFacts, writeRunFacts, RUN_FACTS_ENV } = require('../../../dist/vendor/devkit/test/run-facts.js');
const { CI_FLAGS } = require('../../../dist/vendor/devkit/ci.js');

const PKG = path.join(__dirname, '..', '..', '..');
// Run from the fixtures folder, so the `_` name that keeps it out of discovery does not hide it.
const FIXTURES = path.join(__dirname, '..', '..', '_in-app');
// The verb builds the boot app only for a run that selects a boot suite, and this file is none.
const NO_BOOT_APP = readRunFacts().boot.skip || false;
// What a fixture's apps read of this run: its facts, and the CI flags their launch follows.
const RUN_ENV = Object.fromEntries([RUN_FACTS_ENV, ...CI_FLAGS].map((key) => [key, process.env[key]]));

// One fixture under the kit's runner, `env` added to the child's.
const runFixture = (name, env = {}) => runKitFixture(FIXTURES, [name], { ...RUN_ENV, ...env });

// The same promises on each layer's fixture: names, a Node check's own failure, the JSON path.
const LAYERS = [
  ['main', false, 'value.found.byId is a Map instance', /\+\s+windows: 1/, /-\s+windows: 2/],
  ['renderer', false, 'value.seen is a Set instance', /\+\s+'page'/, /-\s+'window'/],
  ['boot', NO_BOOT_APP, 'value.steps[1] is a function', /\+\s+booted: 'staged app'/, /-\s+booted: 'project dist'/],
];

for (const [layer, skip, jsonFault, actualLine, expectedLine] of LAYERS) {
  describe(`${layer} inApp cases under the kit`, { skip }, () => {
    let fixture;
    before(() => {
      fixture = runFixture(`${layer}.test.js`);
    });

    test('each case shows in the kit\'s output by its name, and a passing check passes', () => {
      assert.ok(marked(fixture.output, '✓', `${layer} passes its Node check`), fixture.output);
      assert.ok(marked(fixture.output, '✗', `${layer} fails its Node check`), fixture.output);
      assert.equal(fixture.status, 1, fixture.output);
    });

    test('a failing Node check fails its case with Node\'s assertion message and diff', () => {
      assert.ok(fixture.output.includes('Expected values to be strictly deep-equal'), fixture.output);
      assert.match(fixture.output, actualLine);
      assert.match(fixture.output, expectedLine);
    });

    test('a value that is not plain JSON fails its case naming its path', () => {
      assert.ok(fixture.lines.some((line) => line.startsWith(`✗ ${layer} returns`)), fixture.output);
      assert.ok(fixture.output.includes(`the case returned a value that is not plain JSON: ${jsonFault}`), fixture.output);
    });
  });
}

// How a suite of each module form takes assert and the door.
const LOADS = {
  mjs: 'import assert from \'node:assert/strict\';\nimport { inApp } from \'@omega.js/desktop/test\';',
  cjs: 'const assert = require(\'node:assert/strict\');\nconst { inApp } = require(\'@omega.js/desktop/test\');',
};
// What each layer's case runs: `main` loads the whole file in the app, so its case reaches the file's own name.
const FORM_RUNS = [
  ['main', false, '() => HELD_BY_THE_FILE'],
  ['renderer', false, '() => \'held by the file\''],
  ['boot', NO_BOOT_APP, '() => \'held by the file\''],
];

for (const [layer, skip, runs] of FORM_RUNS) {
  describe(`${layer} inApp cases of a suite named .mjs or .cjs`, { skip }, () => {
    for (const [ext, loads] of Object.entries(LOADS)) {
      test(`a .test.${ext} suite lists its case, runs it in the app and checks its value in Node`, () => {
        const name = `${layer} runs from a .${ext} suite`;
        const dir = writeLinkedTree({
          [`form.test.${ext}`]: `${loads}

const HELD_BY_THE_FILE = 'held by the file';

inApp('${layer}', ({ test }) => {
  test('${name}', ${runs}, (value) => assert.equal(value, 'held by the file'));
});
`,
        }, 'desktop-suite-form-', { '@omega.js/desktop': PKG });
        const { status, output } = runKitFixture(dir, [], RUN_ENV);

        assert.equal(status, 0, output);
        assert.ok(marked(output, '✓', name), output);
      });
    }
  });
}

describe('an app that ends early', () => {
  test('fails every case it had not reported, and keeps the one it had', () => {
    const { status, output } = runFixture('early-end.test.js');

    assert.equal(status, 1, output);
    assert.ok(marked(output, '✓', 'reported before the end'), output);
    assert.ok(marked(output, '✗', 'ends the app'), output);
    assert.ok(marked(output, '✗', 'cut off by the end'), output);
  });
});

describe('a main file whose inApp calls sit in describes Node never runs', () => {
  test('numbers its calls as Node does, so the one Node lists runs its own fn', () => {
    const { status, output, lines } = runFixture('skipped-describe.test.js');

    assert.equal(status, 0, output);
    assert.ok(marked(output, '✓', 'runs after the skipped describes'), output);
    assert.ok(marked(output, '✓', 'a Node case marked only'), output);
    assert.ok(lines.some((line) => line.startsWith('⊘ a Node case skipped')), output);
  });
});

describe('a main file whose describe skips through fixtureOnly() on a run that boots another project', () => {
  test('skips it in the app as Node does, so the one call Node lists runs its own fn', () => {
    const facts = { ...readRunFacts(), boot: { projectRoot: mkTmp('desktop-not-fixture-') } };
    const factsFile = writeRunFacts(mkTmp('desktop-run-facts-'), facts);
    const { status, output } = runFixture('fixture-only.test.js', { [RUN_FACTS_ENV]: factsFile });

    assert.equal(status, 0, output);
    assert.ok(marked(output, '✓', 'runs after the fixture-only describe'), output);
  });
});

describe('a page whose renderer crashes', () => {
  test('fails every case it had not reported, naming the lost renderer, and keeps the one it had', () => {
    const { status, output } = runFixture('renderer-gone.test.js');

    assert.equal(status, 1, output);
    assert.ok(marked(output, '✓', 'reported before the crash'), output);
    for (const name of ['crashes its renderer', 'cut off by the crash']) {
      const failure = failureOf(fileBlock(output, 'renderer-gone.test.js'), name);
      assert.match(failure, /^the renderer app exited with code 1/, output);
      // The reason is Chromium's word for how the process ended (`killed` for a forced crash on macOS).
      assert.match(failure, /the page's renderer is gone: \w+/, output);
    }
  });
});

describe('a main or renderer app that goes silent', () => {
  test('fails at its idle budget naming the last runtime.log line', () => {
    // Two seconds for the launch and the one its case states.
    const { status, output } = runFixture('main-idle.test.js', { OMEGA_TEST_BOOT_TIMEOUT_MS: '2000' });

    assert.equal(status, 1, output);
    assert.match(output, /the main app printed no case event for 3s; last runtime\.log line: "/);
  });
});

describe('a page run that fails after its cases', () => {
  test('keeps the cases it reported and fails the app session with the page\'s error', () => {
    const { status, output } = runFixture('renderer-after.test.js');

    assert.equal(status, 1, output);
    assert.ok(marked(output, '✓', 'reported before the hook'), output);
    assert.ok(marked(output, '✗', 'app session'), output);
    assert.ok(output.includes('the page after hook broke'), output);
  });
});
