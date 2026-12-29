/**
 * Two `omega test` runs of one target at once, against the real firebase-tools: each has a
 * database, caught mails and ports of its own. The first run's suite writes a document, has
 * its functions send a mail, and waits until the second run, whose seed empties its database
 * and whose suite clears its mails, has come and gone.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, suiteTimeout, SPAWN_TIMEOUT } = require('@omega.js/backend/test');
const { backendTarget, startVerb, runVerb } = require('../../lib/_backend-target.js');

// A boot, the seed and one suite. The first run waits the second one out besides.
const RUN_TIMEOUT = SPAWN_TIMEOUT * 4;

// The case's own limit is twelve spawns, so it ends on its own verdict first
suiteTimeout(780_000);

// What every suite of the target starts with: the ports of its run go beside the target, whole at once
const HEAD = `const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { test, emulator, SPAWN_TIMEOUT } = require('@omega.js/backend/test');
const { readCaptured, clearCaptured } = require(${JSON.stringify(require.resolve('../../../dist/test/utils/email-capture.js'))});

const at = (name) => path.join(__dirname, '..', name);
const DOC = '_test/two-runs';
const notePorts = (name, { emulatorPorts }) => {
  fs.writeFileSync(at('noting'), JSON.stringify(emulatorPorts));
  fs.renameSync(at('noting'), at(name));
};
`;

const FIRST_SUITE = `${HEAD}
test('what this run wrote and caught is there once the other has ended', { timeout: SPAWN_TIMEOUT * 6 }, async (t) => {
  const { omega, http, firestore, config } = await emulator();
  const mails = () => readCaptured(omega).filter(({ to }) => to.includes('first@example.com')).length;

  await firestore.set(DOC, { owner: null, by: 'first' });
  await http.as('none').post('omega/emails', { id: 'general:download-app-link', email: 'first@example.com' });
  await t.waitFor(() => assert.strictEqual(mails(), 1), { timeout: SPAWN_TIMEOUT });

  notePorts('first.json', config);
  await t.waitFor(() => assert.ok(fs.existsSync(at('second-ended'))), { timeout: SPAWN_TIMEOUT * 5, interval: 100 });

  assert.deepStrictEqual([await firestore.get(DOC), mails()], [{ owner: null, by: 'first' }, 1]);
});
`;

const SECOND_SUITE = `${HEAD}
test('this run writes the same document and clears its mails', async () => {
  const { omega, firestore, config } = await emulator();

  clearCaptured(omega);
  await firestore.set(DOC, { owner: null, by: 'second' });
  notePorts('second.json', config);
});
`;

describe('two omega test runs of one target at once', () => {
  test('both end green, each on ports of its own, and the first keeps what it wrote and caught', { timeout: SPAWN_TIMEOUT * 12 }, async (t) => {
    const dir = backendTarget({ 'test/first.test.js': FIRST_SUITE, 'test/second.test.js': SECOND_SUITE });
    const at = (name) => path.join(dir, name);
    // As a person types them: the verb alone knows that it is a test
    const env = { OMEGA_TEST_PORTS: undefined };

    const first = startVerb(dir, ['test/first.test.js'], { env, timeout: RUN_TIMEOUT * 2 });
    // Asked once and waited for: the verb takes its stack down itself
    t.after(() => { first.child.kill('SIGTERM'); return first.done; });
    await t.waitFor(() => assert.ok(fs.existsSync(at('first.json')), first.output()), { timeout: RUN_TIMEOUT, interval: 200 });

    const second = await runVerb(dir, ['test/second.test.js'], { env, timeout: RUN_TIMEOUT });
    fs.writeFileSync(at('second-ended'), '');
    const { status } = await first.done;

    assert.strictEqual(status, 0, first.output());
    assert.strictEqual(second.status, 0, second.output);
    const [ofFirst, ofSecond] = ['first.json', 'second.json'].map((name) => Object.values(JSON.parse(fs.readFileSync(at(name), 'utf8'))));
    assert.deepStrictEqual(ofSecond.filter((port) => ofFirst.includes(port)), []);
  });
});
