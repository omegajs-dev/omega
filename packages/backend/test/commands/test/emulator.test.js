/**
 * `omega test --scope=all` on a backend target, against a REAL emulator: the
 * verb boots it, for a scratch target of its own whose
 * config pins free ports under the ephemeral range, never the classic ones. Two target
 * suites record what each saw into the target, a third writes events while the functions
 * load again, one framework suite runs after them, the run happens once, and each case
 * reads it. The last case is a run in a target whose `omega emulator` is up.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, before, marked, start, freePorts, suiteTimeout, SPAWN_TIMEOUT } = require('@omega.js/backend/test');
const { EMULATORS, backendTarget, runVerb, childEnv } = require('../../lib/_backend-target.js');
const { distFile, changedCli } = require('../../lib/_firebase-stand-in.js');

// An emulator boot, the seed and three suites: several spawn timeouts. The hook that awaits
// the run has one more, so the run's own limit ends first.
const EMULATOR_TIMEOUT = SPAWN_TIMEOUT * 7;

// The hook at eight spawns and the case that joins an emulator at nine, so each ends on its own verdict first
suiteTimeout(1_080_000);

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
    await admin.firestore().doc('runner/setup').set({ owner: null, ran: true });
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
    await admin.firestore().collection('pings').doc(sent.at(-1)).set({ owner: null, sent: true });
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

// The one suite of a run that joins an emulator: it records its ports, the setups before
// it, and who `http.as('basic')` signed in as on that run's keys.
const JOINED_SUITE = `const fs = require('node:fs');
const path = require('node:path');
const { test, emulator } = require('@omega.js/backend/test');

const ROOT = path.join(__dirname, '..');
const setups = fs.readFileSync(path.join(ROOT, 'setup-runs.txt'), 'utf8').split('\\n').filter(Boolean).length;

test('the joined run records what its file saw', async () => {
  const { http, accounts, config } = await emulator();
  const signedIn = (await http.as('basic').get('omega/test/authenticate')).data.user.auth.uid;
  fs.writeFileSync(path.join(ROOT, 'joined.json'), JSON.stringify({ ports: config.emulatorPorts, setups, seeded: accounts.basic.uid, signedIn }));
});
`;

// A target suite that passes, and leaves a document behind that names nobody.
const OWNERLESS_SUITE = `const { test, emulator } = require('@omega.js/backend/test');

test('a note is stored with no owner', async () => {
  const { firestore } = await emulator();
  await firestore.set('notes/first', { text: 'Hello' });
});
`;

// The verb's CLI, its watch of the framework's own source off: the functions load again on every save there.
const UNWATCHED_CLI = changedCli(`require(${distFile('cli/commands/watch.js')}).prototype.startBackground = () => null;`);

describe('omega test on a backend target, against a real emulator', () => {
  let run;

  // One target with the hook and three recording suites, run once; its cases read the one run.
  before(async () => {
    const pins = await freePorts(EMULATORS);
    const dir = backendTarget({
      'src/index.js': PINGED_INDEX,
      'test/_init.js': INIT_HOOK,
      ...Object.fromEntries(FILES.map((name) => [`test/runner-facts/${name}.test.js`, FACTS_SUITE(name, pins)])),
      'test/runner-facts/reload.test.js': RELOAD_SUITE,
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

  test('a Firestore event made while the functions load again still reaches its function, where npm has no registry to reach', () => {
    const { result, reload } = run;
    assert.notStrictEqual(reload, null, `the reloading suite ran\n${result.output}`);
    assert.deepStrictEqual(reload.lost, [], `none of the ${reload.sent} events is lost`);
  });
});

describe('omega test in a target whose omega emulator is up', () => {
  test('it joins that emulator, starts none, and seeds it once before its suite; a suite that leaves a document with no owner fails the next run', { timeout: SPAWN_TIMEOUT * 9 }, async (t) => {
    // Every port of the stack pinned, so it takes none that a developer's own looks for
    const ports = await freePorts([...EMULATORS, 'hub', 'logging', 'eventarc', 'tasks', 'websocket'], { apart: 5 });
    const dir = backendTarget({ 'cli.js': UNWATCHED_CLI, 'test/_init.js': INIT_HOOK, 'test/joined.test.js': JOINED_SUITE, 'test/ownerless.test.js': OWNERLESS_SUITE }, { ports });
    // As a person types them: `omega emulator` is no test, and the test verb alone knows that it is one
    const typed = { OMEGA_TEST_PORTS: undefined };
    const up = start(process.execPath, ['cli.js', 'emulator', '--no-https', '--no-seed'], { cwd: dir, env: childEnv(typed), detached: true, timeout: SPAWN_TIMEOUT * 8 });
    // Asked once and waited for: the verb takes its stack down itself
    t.after(() => { up.child.kill('SIGTERM'); return up.done; });
    await t.waitFor(() => assert.match(up.output(), /Emulator ready/), { timeout: SPAWN_TIMEOUT * 3, interval: 200 });

    const { status, output } = await runVerb(dir, ['test/joined.test.js'], { env: typed, timeout: SPAWN_TIMEOUT * 2 });

    assert.strictEqual(status, 0, output);
    assert.ok(output.includes('Running tests against EXISTING emulator'), output);
    assert.strictEqual(output.includes(BOOT_LINE), false, output);
    const { seeded, ...saw } = JSON.parse(fs.readFileSync(path.join(dir, 'joined.json'), 'utf8'));
    assert.deepStrictEqual(saw, { ports, setups: 1, signedIn: seeded });

    const next = await runVerb(dir, ['test/ownerless.test.js'], { env: typed, timeout: SPAWN_TIMEOUT * 2 });

    assert.ok(marked(next.output, '✓', 'a note is stored with no owner'), next.output);
    assert.ok(next.output.includes('notes: ') && next.output.includes('(notes/first)'), next.output);
    assert.strictEqual(next.status, 1, next.output);
  });
});
