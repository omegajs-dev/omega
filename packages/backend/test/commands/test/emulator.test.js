/**
 * `omega test --scope=all` on a backend target, against a REAL emulator: the one
 * suite here that boots one, through the verb, for a scratch target of its own whose
 * config pins free ports under the ephemeral range, never the classic ones. Two target
 * suites record what each saw into the target, a third writes events while the functions
 * load again, a fourth runs a second `omega test` that adopts the running emulator, one
 * framework suite runs after them, the run happens once, and each case reads it.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, before, marked, freePorts, SPAWN_TIMEOUT } = require('@omega.js/backend/test');
const { EMULATORS, backendTarget, runVerb } = require('../../lib/_backend-target.js');

// An emulator boot, the seed, three suites and a second verb adopting the boot: several spawn timeouts.
// The hook that awaits the run has one more, so the run's own limit ends first.
const EMULATOR_TIMEOUT = SPAWN_TIMEOUT * 9;

// The persona the target's hook adds to the seed.
const HOOK_PERSONA = { id: 'runner-probe', uid: '_test-runner-probe' };

// The target's hook, as a brand writes one: one extra persona, and a setup that
// leaves a line per run beside the target, the pid of the verb it ran in, and a
// document in the emulator.
const INIT_HOOK = `import fs from 'node:fs';
import path from 'node:path';

export default () => ({
  accounts: [
    { id: '${HOOK_PERSONA.id}', uid: '${HOOK_PERSONA.uid}', email: '_test.${HOOK_PERSONA.id}@{domain}', properties: {} },
  ],
  async setup({ admin }) {
    fs.appendFileSync(path.join(import.meta.dirname, '..', 'setup-runs.txt'), \`\${process.pid}\\n\`);
    await admin.firestore().doc('runner/setup').set({ ran: true });
  },
});
`;

// The pinned emulators a target suite probes for a listener.
const PROBED = ['hosting', 'functions', 'firestore', 'auth'];

/**
 * A target suite that records, beside the target, what its file saw: first, at
 * `listening-<name>.json`, which pinned ports a listener answers on; then, at
 * `facts-<name>.json`, its pid, the setup runs before it, who `http.as` signed
 * in as, the setup's document, and whether a connect off the machine threw.
 * @param {string} name - The file's name in the record
 * @param {object} pins - The target's emulator port pins
 * @returns {string}
 */
const FACTS_SUITE = (name, pins) => `const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { test, emulator } = require('@omega.js/backend/test');

const ROOT = path.join(__dirname, '..', '..');
const PINS = ${JSON.stringify(Object.fromEntries(PROBED.map((emulatorName) => [emulatorName, pins[emulatorName]])))};
const setupFile = path.join(ROOT, 'setup-runs.txt');
const setupRuns = fs.existsSync(setupFile) ? fs.readFileSync(setupFile, 'utf8').split('\\n').filter(Boolean).length : 0;

const answers = (port) => new Promise((resolve) => {
  const socket = net.connect(port, '127.0.0.1', () => { socket.destroy(); resolve(true); });
  socket.on('error', () => resolve(false));
});

test('${name} records what its file saw', async () => {
  const listening = {};
  for (const [emulatorName, port] of Object.entries(PINS)) listening[emulatorName] = await answers(port);
  fs.writeFileSync(path.join(ROOT, 'listening-${name}.json'), JSON.stringify(listening));

  const { http, accounts, firestore, admin } = await emulator();
  const signedIn = async (persona) => (await http.as(persona).get('omega/test/authenticate')).data.user.auth.uid;

  let socket = null;
  let offMachineThrew = false;
  try {
    socket = new net.Socket();
    socket.on('error', () => {});
    socket.connect(443, 'example.com');
  } catch {
    offMachineThrew = true;
  } finally {
    socket.destroy();
  }

  fs.writeFileSync(path.join(ROOT, 'facts-${name}.json'), JSON.stringify({
    pid: process.pid,
    setupRuns,
    basic: { seeded: accounts.basic.uid, signedIn: await signedIn('basic'), asUser: await signedIn('user') },
    hookPersona: { seeded: accounts['${HOOK_PERSONA.id}'].uid, signedIn: await signedIn('${HOOK_PERSONA.id}') },
    setupDoc: await firestore.exists('runner/setup'),
    offMachineThrew,
  }));

  // Last, as its own record: a database the run never pointed at the emulator may never answer, so the read is bounded.
  const database = { host: process.env.FIREBASE_DATABASE_EMULATOR_HOST ?? null, readBack: null, error: null };
  let bound;
  try {
    const ref = admin.database().ref('_test/runner-${name}');
    const roundTrip = ref.set({ by: '${name}' }).then(() => ref.once('value'));
    const unanswered = new Promise((resolve, reject) => { bound = setTimeout(() => reject(new Error('the database never answered')), 20000); });
    database.readBack = (await Promise.race([roundTrip, unanswered])).val();
  } catch (error) {
    database.error = error.message;
  } finally {
    clearTimeout(bound);
  }
  fs.writeFileSync(path.join(ROOT, 'database-${name}.json'), JSON.stringify(database));
});
`;

const FILES = ['a', 'b'];

// The target's functions: omega's, and one of its own that leaves a line per event beside the target.
const PINGED_INDEX = `const fs = require('node:fs');
const path = require('node:path');
const omega = require('@omega.js/backend');

omega.initialize({});

const { firestore } = omega.firebase.functions;

omega.functions.pingsOnCreate = firestore.onDocumentCreated('pings/{id}', ({ context }) => {
  fs.appendFileSync(path.join(__dirname, '..', 'pings.txt'), \`\${context.params.id}\\n\`);
});

module.exports = omega.functions;
`;

// A target suite that has the running emulator load the functions again, as a save in src/ does, and
// makes an event twice a second until it has. The emulator hands each one over once, so the suite
// records, at `reload.json`, the ones that never came. Between two events its connection is idle, as
// between two of a person's.
const RELOAD_SUITE = `const fs = require('node:fs');
const path = require('node:path');
const { test, emulator, SPAWN_TIMEOUT } = require('@omega.js/backend/test');

const ROOT = path.join(__dirname, '..', '..');
const ENTRY = path.join(ROOT, 'dist', 'index.js');
const PINGS = path.join(ROOT, 'pings.txt');

const loads = () => fs.readFileSync(path.join(ROOT, 'dist', 'emulator.log'), 'utf8').split('Loaded functions definitions').length;
const came = () => (fs.existsSync(PINGS) ? fs.readFileSync(PINGS, 'utf8').split('\\n').filter(Boolean) : []);

test('events are made while the functions load again', { timeout: SPAWN_TIMEOUT * 2 }, async (t) => {
  const { admin } = await emulator();
  const sent = [];
  const send = async () => {
    sent.push(\`ping-\${sent.length}\`);
    await admin.firestore().collection('pings').doc(sent.at(-1)).set({ sent: true });
  };
  const lost = () => sent.filter((id) => !came().includes(id));
  const allCame = () => t.waitFor(() => { if (lost().length > 0) throw new Error(\`\${lost()} never came\`); }, { timeout: SPAWN_TIMEOUT / 2 });

  await send();
  await allCame();

  const before = loads();
  fs.writeFileSync(ENTRY, fs.readFileSync(ENTRY));
  while (loads() === before) {
    await send();
    await new Promise((resolve) => { setTimeout(resolve, 500); });
  }
  // A lost one never comes: the record below says so, not this wait
  await allCame().catch(() => {});
  fs.writeFileSync(path.join(ROOT, 'reload.json'), JSON.stringify({ sent: sent.length, lost: lost() }));
});
`;

// One framework suite the run takes beside the target's, as typed in the target, and one of its cases.
const FRAMEWORK_SUITE = 'node_modules/@omega.js/backend/test/runtime/sanitize.test.js';
const FRAMEWORK_CASE = 'strips-script-tags';

// The line each emulator boot of the verb prints.
const BOOT_LINE = 'Starting Firebase emulator...';

// The one suite the adopting run carries: it records its pid, the setup pids
// it found before it ran, and who `http.as('basic')` signed in as on that run's keys.
const PROBE_SUITE = `const fs = require('node:fs');
const path = require('node:path');
const { test, emulator } = require('@omega.js/backend/test');

const ROOT = path.join(__dirname, '..', '..');
const setupPids = fs.readFileSync(path.join(ROOT, 'setup-runs.txt'), 'utf8').split('\\n').filter(Boolean);

test('the adopting run records what its file saw', async () => {
  const { http, accounts } = await emulator();
  const signedIn = (await http.as('basic').get('omega/test/authenticate')).data.user.auth.uid;
  fs.writeFileSync(path.join(ROOT, 'adopt-facts.json'), JSON.stringify({ pid: process.pid, setupPids, basic: { seeded: accounts.basic.uid, signedIn } }));
});
`;

// Last in the outer run, so no outer file meets the second seed: a second
// `omega test` in the same target while the first one's emulator is up.
const ADOPT_SUITE = `const fs = require('node:fs');
const path = require('node:path');
const { test, SPAWN_TIMEOUT } = require('@omega.js/backend/test');
const { runVerb } = require(${JSON.stringify(path.join(__dirname, '..', '..', 'lib', '_backend-target.js'))});

const ROOT = path.join(__dirname, '..', '..');

test('a second omega test runs in the target', { timeout: SPAWN_TIMEOUT * 3 }, async () => {
  const result = await runVerb(ROOT, ['test/adopt-probe'], { timeout: SPAWN_TIMEOUT * 2 });
  fs.writeFileSync(path.join(ROOT, 'adopt.json'), JSON.stringify(result));
});
`;

describe('omega test on a backend target, against a real emulator', () => {
  let run;

  // One target with the hook, three recording suites and the adopting one, run once; its cases read the one run.
  before(async () => {
    const pins = await freePorts(EMULATORS);
    const dir = backendTarget({
      'src/index.js': PINGED_INDEX,
      'test/_init.js': INIT_HOOK,
      ...Object.fromEntries(FILES.map((name) => [`test/runner-facts/${name}.test.js`, FACTS_SUITE(name, pins)])),
      'test/runner-facts/reload.test.js': RELOAD_SUITE,
      'test/runner-facts/z-adopt.test.js': ADOPT_SUITE,
      'test/adopt-probe/probe.test.js': PROBE_SUITE,
    }, { ports: pins });
    const result = await runVerb(dir, ['--scope=all', 'test/runner-facts', FRAMEWORK_SUITE], { timeout: EMULATOR_TIMEOUT });
    // A record a suite never wrote reads null, and the case naming it fails with the run's output.
    const record = (file) => (fs.existsSync(path.join(dir, file)) ? JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')) : null);
    const setupFile = path.join(dir, 'setup-runs.txt');
    run = {
      dir,
      pins,
      result,
      database: Object.fromEntries(FILES.map((name) => [name, record(`database-${name}.json`)])),
      facts: Object.fromEntries(FILES.map((name) => [name, record(`facts-${name}.json`)])),
      listening: Object.fromEntries(FILES.map((name) => [name, record(`listening-${name}.json`)])),
      reload: record('reload.json'),
      adopt: record('adopt.json'),
      adoptFacts: record('adopt-facts.json'),
      setupPids: fs.existsSync(setupFile) ? fs.readFileSync(setupFile, 'utf8').split('\n').filter(Boolean) : [],
    };
  }, { timeout: EMULATOR_TIMEOUT + SPAWN_TIMEOUT });

  test('the emulator boots and is seeded once, each file runs in its own process, http.as signs in a persona, and a connect off the machine throws', () => {
    const { result, facts } = run;
    assert.strictEqual(result.status, 0, result.output);
    // The emulator the test verb starts writes its traffic to dist/emulator.log (docs/backend/logging.md).
    assert.ok(fs.existsSync(path.join(run.dir, 'dist', 'emulator.log')), `the verb booted the target's emulator\n${result.output}`);

    for (const name of FILES) {
      const seen = facts[name];
      assert.notStrictEqual(seen, null, `${name}.test.js ran\n${result.output}`);
      assert.ok(seen.basic.seeded, `${name}.test.js sees the seeded basic persona`);
      assert.strictEqual(seen.basic.signedIn, seen.basic.seeded, `${name}.test.js signs in as basic through http.as`);
      assert.strictEqual(seen.basic.asUser, seen.basic.seeded, `${name}.test.js signs in as basic through http.as('user')`);
      // The setup's document is written once, after the seed: a file that seeded again would have wiped it.
      assert.strictEqual(seen.setupDoc, true, `${name}.test.js still sees the setup's document`);
      assert.strictEqual(seen.offMachineThrew, true, `${name}.test.js cannot connect off the machine`);
      assert.notStrictEqual(seen.pid, result.pid, `${name}.test.js runs outside the verb's process`);
    }
    assert.notStrictEqual(facts.a.pid, facts.b.pid, 'each file runs in its own process');
  });

  test('under --scope=all the emulator boots and the setup runs once for both scopes, the target\'s suites first, then the framework\'s', () => {
    const { result } = run;
    assert.strictEqual(result.output.split(BOOT_LINE).length - 1, 1, `one boot for the run\n${result.output}`);
    assert.strictEqual(run.setupPids.filter((pid) => pid === String(result.pid)).length, 1, `one setup for the run\n${result.output}`);
    assert.ok(marked(result.output, '✓', FRAMEWORK_CASE), `the framework's suite ran\n${result.output}`);
    assert.ok(result.output.indexOf('a records what its file saw') < result.output.indexOf(FRAMEWORK_CASE), `the target ran first\n${result.output}`);
  });

  test('a target whose config pins its emulator ports boots the emulator on those ports', () => {
    const { result, listening } = run;
    for (const name of FILES) {
      assert.notStrictEqual(listening[name], null, `${name}.test.js ran to probe the pinned ports\n${result.output}`);
      for (const emulatorName of PROBED) {
        assert.strictEqual(listening[name][emulatorName], true, `${name}.test.js finds the ${emulatorName} emulator on its pinned port`);
      }
    }
  });

  test('a suite\'s admin.database() reaches the emulator\'s Realtime Database on its pinned port', () => {
    const { result, database, pins } = run;
    for (const name of FILES) {
      const seen = database[name];
      assert.notStrictEqual(seen, null, `${name}.test.js ran to reach the database\n${result.output}`);
      assert.strictEqual(seen.host, `127.0.0.1:${pins.database}`, `${name}.test.js names the pinned database port as its emulator host`);
      assert.deepStrictEqual(seen.readBack, { by: name }, `${name}.test.js reads back what it wrote${seen.error ? `: ${seen.error}` : ''}`);
    }
  });

  test('a hook\'s accounts are seeded, and its setup runs once, before the first file', () => {
    const { result, facts } = run;
    const ranIn = run.setupPids.filter((pid) => pid === String(result.pid));
    assert.strictEqual(ranIn.length, 1, `the setup ran once in the verb\n${result.output}`);

    for (const name of FILES) {
      const seen = facts[name];
      assert.notStrictEqual(seen, null, `${name}.test.js ran\n${result.output}`);
      assert.strictEqual(seen.setupRuns, 1, `the setup had run when ${name}.test.js started`);
      assert.strictEqual(seen.hookPersona.seeded, HOOK_PERSONA.uid, `${name}.test.js sees the hook's persona seeded`);
      assert.strictEqual(seen.hookPersona.signedIn, HOOK_PERSONA.uid, `${name}.test.js signs in as the hook's persona`);
    }
  });

  test('a second omega test adopts the running emulator through the ports file, seeds it once and runs its suite through the kit', () => {
    const { result, adopt, adoptFacts, setupPids } = run;
    assert.notStrictEqual(adopt, null, `the adopting suite ran\n${result.output}`);
    assert.strictEqual(adopt.status, 0, adopt.output);
    assert.ok(adopt.output.includes('Running tests against EXISTING emulator'), `the second run adopted the first one's emulator\n${adopt.output}`);
    assert.strictEqual(adopt.output.includes('Starting emulator and running tests'), false, `and booted none of its own\n${adopt.output}`);
    assert.match(adopt.output, /^1 passed, 0 failed/m, 'the kit ran its one suite');

    assert.notStrictEqual(adoptFacts, null, `the adopting run's suite ran\n${adopt.output}`);
    assert.notStrictEqual(adoptFacts.pid, adopt.pid, 'its suite runs outside the verb\'s process');
    const seededBefore = adoptFacts.setupPids.filter((pid) => pid === String(adopt.pid));
    assert.strictEqual(seededBefore.length, 1, `it seeded and ran the setup once before its suite\n${adopt.output}`);
    assert.strictEqual(setupPids.filter((pid) => pid === String(adopt.pid)).length, 1, 'and never again');
    assert.strictEqual(adoptFacts.basic.signedIn, adoptFacts.basic.seeded, 'its suite signs in as basic on the keys its own seed wrote');
  });

  test('a Firestore event made while the functions load again still reaches its function, where npm has no registry to reach', () => {
    const { result, reload } = run;
    assert.notStrictEqual(reload, null, `the reloading suite ran\n${result.output}`);
    assert.deepStrictEqual(reload.lost, [], `none of the ${reload.sent} events is lost`);
  });
});
