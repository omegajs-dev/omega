// runKitFixture: the kit's runner as a child over a suite's fixture folder. The
// fixture suite here writes what it saw of its env, so a case reads whether the
// outer run's runner context reached the child run.

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, withEnv, writeTree, runKitFixture } = require('@omega.js/devkit/test');

const DOOR = require.resolve('@omega.js/devkit/test');

// A suite that writes the two probes it reads beside itself, then passes.
const PROBE_SUITE = `const fs = require('node:fs');
const path = require('node:path');
const { test } = require(${JSON.stringify(DOOR)});

test('reads its env', () => {
  const seen = { outer: process.env.WORKKIT_FIXTURE_PROBE ?? null, handed: process.env.FIXTURE_HANDED ?? null };
  fs.writeFileSync(path.join(__dirname, 'seen.json'), JSON.stringify(seen));
});
`;

describe('runKitFixture', () => {
  test('runs the folder\'s suites on an env without the outer runner\'s vars, with the vars it is handed', async () => {
    const dir = writeTree({ 'probe.test.js': PROBE_SUITE }, 'omega-kit-fixture-');

    const { status, output, lines } = await withEnv({ WORKKIT_FIXTURE_PROBE: 'outer' }, () => runKitFixture(dir, [], { FIXTURE_HANDED: 'handed' }));

    assert.equal(status, 0, output);
    assert.ok(lines.includes('✓ reads its env'), output);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'seen.json'), 'utf8')), { outer: null, handed: 'handed' });
  });
});
