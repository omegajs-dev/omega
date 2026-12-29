/**
 * The seed's reset ends before it creates an account, on a cold boot whose auth
 * functions answer late: a real `omega test` over a scratch target of its own,
 * run once. The target's functions, hook and suite are `test/fixtures/seed-reset/`;
 * its suite records the store, and each case reads one record.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, before, freePorts, SPAWN_TIMEOUT } = require('@omega.js/backend/test');
const { EMULATORS, backendTarget, runVerb } = require('../../lib/_backend-target.js');
const { TEST_ACCOUNTS, GOOGLE_ACCOUNTS } = require('../../../dist/test/test-accounts.js');

// An emulator boot, a seed over late functions, two seeds more and two resets: several spawn timeouts.
// The hook that awaits the run has one more, so the run's own limit ends first.
const RUN_TIMEOUT = SPAWN_TIMEOUT * 8;

const fixture = (name) => fs.readFileSync(path.join(__dirname, '..', '..', 'fixtures', 'seed-reset', name), 'utf8');
const uidsOf = (table) => Object.values(table).map(({ uid }) => uid);
const PERSONAS = uidsOf(TEST_ACCOUNTS).sort();

describe('the seed resets the emulator before it creates an account', () => {
  let dir;
  let result;

  before(async () => {
    dir = backendTarget({
      'src/index.js': fixture('index.js'),
      'test/_init.js': fixture('init.mjs'),
      'test/seed/reset.test.js': fixture('suite.js'),
    }, { ports: await freePorts(EMULATORS) });
    result = await runVerb(dir, [], { timeout: RUN_TIMEOUT });
  }, { timeout: RUN_TIMEOUT + SPAWN_TIMEOUT });

  // What the target's suite recorded under `name`, or a failure carrying the run's output.
  const recorded = (name) => {
    const file = path.join(dir, name);
    assert.ok(fs.existsSync(file), `the target's suite wrote ${name}\n${result.output}`);
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  };

  test('functions that answer late cost no test account its record, and the store holds the test accounts alone', () => {
    const { auth, records } = recorded('first.json');

    const everyone = [...PERSONAS, ...uidsOf(GOOGLE_ACCOUNTS)].sort();
    assert.deepStrictEqual(records.sort(), everyone, 'each test account has its record, and no other account has one');
    assert.deepStrictEqual(Object.keys(auth).sort(), everyone, 'each test account is in Auth, and no other');
  });

  test('the seed deletes no account by hand', () => {
    assert.deepStrictEqual(recorded('first.json').deleted, []);
  });

  test('an on-create that never answers ends the seed loudly, the data before it untouched', () => {
    const { error, before: held, after } = recorded('silent.json');

    assert.match(error, /^Pre-flight accounts: auth:on-create never completed for \S+ .*see dist\/emulator\.log/);
    assert.deepStrictEqual(after.records.sort(), held.records.sort(), 'no record was wiped');
  });

  test('a reset run again while the account\'s delete is still to run waits it out, then creates the account', () => {
    const { error, auth, records } = recorded('reset-again.json');

    assert.strictEqual(error, null);
    assert.ok(auth[TEST_ACCOUNTS.basic.uid], 'the account is in Auth again');
    assert.ok(records.includes(TEST_ACCOUNTS.basic.uid), 'and has its new record');
  });

  test('a reset whose triggers answer late tells its caller so, inside the 60s the hosting emulator gives a request', () => {
    const { status, error } = recorded('reset-late.json');

    assert.strictEqual(status, 500, error);
    assert.match(error, /auth:on-create never completed for/);
  });

  test('a refused bulk clear ends the seed with its reason, and creates no test account', () => {
    const { error, before: held, after } = recorded('refused.json');

    assert.match(error, /^Pre-flight accounts: .*503.*the door is shut/);
    for (const uid of PERSONAS) assert.strictEqual(after.auth[uid], held.auth[uid], `${uid} is the account it was`);
    assert.deepStrictEqual(after.records.filter((uid) => PERSONAS.includes(uid)), [], 'and none has a new record');
  });
});
