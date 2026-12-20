// runTestVerb: what a verb run answers when its timeout ended it. runKitFixture: the
// kit's runner as a child over a suite's fixture folder, where the fixture suite writes
// what it saw of its env, so a case reads whether the outer run's runner context
// reached the child run.

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, applyEnv, writeTree, runKitFixture, runTestVerb, SPAWN_TIMEOUT } = require('@omega.js/devkit/test');

// A var of the outer runner's, and what an outer `--yes` sets, once for this file's whole process.
applyEnv({ WORKKIT_FIXTURE_PROBE: 'outer', OMEGA_YES: '1' });

const DOOR = require.resolve('@omega.js/devkit/test');

// A suite that writes the three probes it reads beside itself, then passes.
const PROBE_SUITE = `const fs = require('node:fs');
const path = require('node:path');
const { test } = require(${JSON.stringify(DOOR)});

test('reads its env', () => {
  const seen = { outer: process.env.WORKKIT_FIXTURE_PROBE ?? null, yes: process.env.OMEGA_YES ?? null, handed: process.env.FIXTURE_HANDED ?? null };
  fs.writeFileSync(path.join(__dirname, 'seen.json'), JSON.stringify(seen));
});
`;

describe('runTestVerb', () => {
  test('a run its timeout ended keeps what it printed, then says on its last line which limit ended it', async () => {
    const dir = writeTree({ 'cli.js': "console.log('the verb got this far');\nsetInterval(() => {}, 1000);\n" }, 'omega-verb-child-');

    // Waited out whole, yet long enough for a loaded machine to boot node
    const timeout = SPAWN_TIMEOUT / 6;
    const { output, timedOut } = await runTestVerb(path.join(dir, 'cli.js'), dir, [], { timeout });

    assert.equal(timedOut, true, output);
    assert.deepEqual(output.split('\n').filter(Boolean), ['the verb got this far', `omega test timed out after ${timeout}ms`]);
  });

  test('a run that ends by itself answers what it printed and no more', async () => {
    const dir = writeTree({ 'cli.js': "console.log('the verb ran');\n" }, 'omega-verb-child-');

    const { status, output, timedOut } = await runTestVerb(path.join(dir, 'cli.js'), dir, [], { timeout: SPAWN_TIMEOUT });

    assert.deepEqual({ status, output, timedOut }, { status: 0, output: 'the verb ran\n', timedOut: false });
  });
});

describe('runKitFixture', () => {
  test('runs the folder\'s suites on an env without the outer runner\'s vars or an outer --yes, with the vars it is handed', async () => {
    const dir = writeTree({ 'probe.test.js': PROBE_SUITE }, 'omega-kit-fixture-');

    const { status, output, lines } = await runKitFixture(dir, [], { FIXTURE_HANDED: 'handed' });

    assert.equal(status, 0, output);
    assert.ok(lines.includes('✓ reads its env'), output);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'seen.json'), 'utf8')), { outer: null, yes: null, handed: 'handed' });
  });
});
