/**
 * The throwaway Firestore and Auth emulators a suite file boots: ports of its own, one
 * temp project dir, the suite's own calls as an owner, a teardown that lets node exit.
 * A suite drives its own calls on them (`startEmulator`), or a page's SDK (`startFirebase`).
 *
 * The child is its own process GROUP: a SIGTERM to the CLI's pid alone leaves a
 * holder of these pipes open, and node never exits. firebase-tools spawns the java
 * emulator detached in a group of its own, out of any group signal's reach, so the
 * stop path ends in collectStrayEmulators.
 *
 * A suite that boots them declares `{ skip: needs('firebase', 'java') }`: a missing tool fails it.
 */
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { realpathSync } = require('node:fs');
const http = require('node:http');
const { join } = require('node:path');
const jetpack = require('fs-jetpack');
const { mkTmp, run, endTree } = require('workkit-core/test');
const { CLASSIC_PORTS, resolvePorts } = require('@omega.js/config');
const { freePort } = require('./free-port.js');
const { encodeFields, decodeFields } = require('../firestore-values.js');
const { endProcesses } = require('../process-tree.js');

const LOG_TAG = '[@omega.js/devkit:test:emulator]';

const READY_TIMEOUT_MS = Number(process.env.OMEGA_EMULATOR_READY_TIMEOUT || 180000);
const HARD_KILL_AFTER_MS = 15000;
const COLLECT_LOOKUP_TIMEOUT_MS = 5000;
const COLLECT_GRACE_MS = 2000;

// The boots one start gets, the first included: no boot takes a port of an earlier one, so a second loss is one more race.
const MAX_BOOTS = 3;

// ─── Calls ───────────────────────────────────────────────────────────────────

// What an emulator takes for an owner, in place of a Google access token.
const OWNER = { authorization: 'Bearer owner', 'content-type': 'application/json' };

/**
 * One request to an emulator, on a connection of its own: the pool behind `fetch` hands out
 * one the emulator has just closed, and a suite may have put a `fetch` of its own in place.
 * @param {string} url - The address.
 * @param {{method: string, headers: object, body?: object|string}} request - A body that is no string is sent as JSON.
 * @param {(text: string) => boolean} [enough] - Ends the read early, once the text so far is.
 * @returns {Promise<{status: number, headers: object, text: string}>}
 */
async function send(url, { method, headers, body }, enough = () => false) {
  const request = http.request(url, { method, headers, agent: false });
  request.end(body === undefined || typeof body === 'string' ? body : JSON.stringify(body));
  const [response] = await once(request, 'response');
  response.setEncoding('utf8');
  let text = '';
  for await (const chunk of response) {
    text += chunk;
    if (enough(text)) break;
  }
  return { status: response.statusCode, headers: response.headers, text };
}

/**
 * One call of the suite's own to an emulator, as an owner: its answer, or null for a read of what is not there.
 * @param {string} url - The address.
 * @param {{method?: string, body?: object}} [request]
 * @returns {Promise<object|null>} Any other answer than 200 fails the case.
 */
async function ask(url, { method = 'GET', body } = {}) {
  const { status, text } = await send(url, { method, headers: OWNER, body });
  if (status === 404 && method === 'GET') return null;
  assert.strictEqual(status, 200, `${method} ${url} answered ${status}: ${text}`);
  return JSON.parse(text || '{}');
}

/**
 * Put a whole document in place.
 * @param {string} documentsUrl - The project's, from `startEmulator`'s `documentsUrl(projectId)`.
 * @param {string} docPath - The document's path in it.
 * @param {object} data - What it holds.
 * @returns {Promise<object>} The document as Firestore answers it.
 */
function seed(documentsUrl, docPath, data) {
  return ask(`${documentsUrl}/${docPath}`, { method: 'PATCH', body: { fields: encodeFields(data) } });
}

/**
 * A document as it stands, the twin of `seed`.
 * @param {string} documentsUrl - The project's, from `startEmulator`'s `documentsUrl(projectId)`.
 * @param {string} docPath - The document's path in it.
 * @returns {Promise<object|null>} What it holds, decoded, or null when there is none.
 */
async function read(documentsUrl, docPath) {
  const doc = await ask(`${documentsUrl}/${docPath}`);
  return doc ? decodeFields(doc.fields || {}) : null;
}

// ─── A page's SDK ────────────────────────────────────────────────────────────

// The SDK's calls, each a route key. A case stages one by naming it in its own routes.
const TOKEN = 'POST /securetoken.googleapis.com/v1/token';
const LOOKUP = 'POST /identitytoolkit.googleapis.com/v1/accounts:lookup';
const SIGN_IN = 'POST /identitytoolkit.googleapis.com/v1/accounts:signInWithPassword';
const LISTEN = '/google.firestore.v1.Firestore/Listen/channel';
const WRITE = '/google.firestore.v1.Firestore/Write/channel';
// A count or other aggregation goes as plain REST, on a path that names the project.
const runAggregation = (projectId) => `POST /v1/projects/${projectId}/databases/(default)/documents:runAggregationQuery`;

// The response headers the SDK reads.
const KEPT_HEADERS = ['content-type', 'x-http-session-id', 'x-client-wire-protocol'];

/**
 * Whether a Firestore channel has sent whole messages, one at least more than a heartbeat
 * (`noop`). The channel stays open and a route answers whole, so that much ends the answer,
 * as a long poll does, and the SDK asks again. Each message is its length, a line end, its text.
 * @param {string} text - What it sent so far.
 * @returns {boolean}
 */
function hasMessage(text) {
  const messages = [];
  for (let rest = text; rest !== '';) {
    const [length] = rest.split('\n', 1);
    const message = rest.slice(length.length + 1, length.length + 1 + Number(length));
    if (!/^\d+$/.test(length) || message.length < Number(length)) return false;
    messages.push(...JSON.parse(message));
    rest = rest.slice(length.length + 1 + Number(length));
  }
  return messages.some(([, sent]) => sent[0] !== 'noop');
}

/**
 * One call of a page's, handed on to the emulator it was sent to. A page's every request
 * ends at its trap, so a route hands the call on from Node and answers what came back.
 * @param {{method: string, url: string, query: object, headers: object, body?: string}} request - The page's call.
 * @returns {Promise<{status: number, headers: object, body: string}>}
 */
async function handOn({ method, url, query, headers, body }) {
  const { host, 'content-length': length, 'accept-encoding': encoding, ...kept } = headers;
  const answer = await send(url, { method, headers: kept, body }, query.RID === 'rpc' ? hasMessage : undefined);
  return {
    status: answer.status,
    headers: Object.fromEntries(Object.entries(answer.headers).filter(([name]) => KEPT_HEADERS.includes(name))),
    body: answer.text,
  };
}

// How the SDK asks whether there is a network at all, once Firestore stops answering. A page
// on Google's Firebase spreads it in its routes too.
const NETWORK_CHECK = { 'https://www.google.com/images/cleardot.gif': { abort: true } };

const HANDED_ON = {
  ...Object.fromEntries([TOKEN, LOOKUP, SIGN_IN, LISTEN, WRITE].map((key) => [key, handOn])),
  ...NETWORK_CHECK,
};

const PASSWORD = 'a-test-password';

/**
 * A suite file's real Firebase: `startEmulator`'s Auth and Firestore under the suite's own
 * rules, the accounts and documents its cases seed and read there, and the routes that hand
 * a page's SDK calls on to them. Each case takes accounts of its own.
 * @param {object} options
 * @param {string} options.projectId - The demo-* project; the Auth emulator reads none off a web key, so every case lives in it.
 * @param {string} options.prefix - Temp-dir prefix, so a stray dir names its suite.
 * @param {string} options.rules - The Firestore rules the project runs under.
 * @returns {Promise<{projectId: string, ports: {auth: number, firestore: number}, config: object, routes: object, account: Function, seed: Function, read: Function, disable: Function, remove: Function, stop: Function}>}
 *   `routes` is `HANDED_ON` plus this project's `runAggregation` route; `config` the one client config on these emulators.
 */
async function startFirebase({ projectId, prefix, rules }) {
  const emulator = await startEmulator({ projectId, prefix });
  const accountsUrl = `http://127.0.0.1:${emulator.authPort}/identitytoolkit.googleapis.com/v1/projects/${projectId}/accounts`;
  const documentsUrl = emulator.documentsUrl(projectId);
  let hosting;

  try {
    await ask(`http://127.0.0.1:${emulator.firestorePort}/emulator/v1/projects/${projectId}:securityRules`, {
      method: 'PUT', body: { rules: { files: [{ name: 'firestore.rules', content: rules }] } },
    });
    hosting = await freePort();
  } catch (error) {
    // The suite gets no `stop` from a start that failed
    await emulator.stop();
    throw error;
  }

  let accounts = 0;
  const ports = { auth: emulator.authPort, firestore: emulator.firestorePort };

  return {
    projectId,
    ports,
    config: {
      environment: 'testing',
      cloud: { config: { apiKey: 'test-key', projectId } },
      dev: { ports: { ...ports, hosting } },
    },
    routes: { ...HANDED_ON, [runAggregation(projectId)]: handOn },
    /**
     * Sign up an account of the case's own, with its document when `doc` is given.
     * @param {object} [options] - `doc`, and the sign-up's own fields, an `email` of the case's included.
     * @returns {Promise<{uid: string, email: string, password: string}>}
     */
    async account({ doc, ...fields } = {}) {
      accounts += 1;
      const signUp = { email: `user-${accounts}@brand.test`, password: PASSWORD, emailVerified: true, ...fields };
      const { localId: uid } = await ask(accountsUrl, { method: 'POST', body: signUp });
      if (doc) await seed(documentsUrl, `users/${uid}`, doc);
      return { uid, email: signUp.email, password: signUp.password };
    },
    seed: (docPath, data) => seed(documentsUrl, docPath, data),
    read: (docPath) => read(documentsUrl, docPath),
    disable: (uid) => ask(`${accountsUrl}:update`, { method: 'POST', body: { localId: uid, disableUser: true } }),
    remove: (uid) => ask(`${accountsUrl}:delete`, { method: 'POST', body: { localId: uid } }),
    stop: emulator.stop,
  };
}

// ─── Lifecycle ───────────────────────────────────────────────────────────────

/**
 * SIGTERM a detached child's whole process GROUP, SIGKILL the group if that is
 * not enough, then destroy the pipes: whatever still holds their far end must
 * not keep this process alive.
 *
 * @param {import('node:child_process').ChildProcess} child - A group leader (spawned `detached: true`).
 * @param {number} hardKillAfterMs - How long SIGTERM gets before SIGKILL.
 * @returns {Promise<void>} Resolves once the group is gone and the pipes are released.
 */
function signalGroup(child, hardKillAfterMs) {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(hard);
      child.stdout?.destroy();
      child.stderr?.destroy();
      resolve();
    };

    const hard = setTimeout(() => {
      endTree(child.pid, 'SIGKILL');
      done();
    }, hardKillAfterMs);

    child.once('exit', done);

    try {
      process.kill(-child.pid, 'SIGTERM');
    } catch {
      done();
    }
  });
}

// ─── Collection ───────────────────────────────────────────────────────

/**
 * Read a bounded line of process table, or nothing at all.
 *
 * BOUNDED because a discovery step that hangs would hold the lane open forever,
 * which is the very failure this file exists to prevent (and plain `lsof` does
 * exactly that on this machine's smbfs mount: pgrep/ps read the process table,
 * never the filesystem). An overrun names NOBODY, and a process the discovery
 * cannot name is spared: the bound can only ever spare a process, never take one.
 * @param {string} file - `pgrep` or `ps`.
 * @param {string[]} args - Its arguments (no shell: the bound must land on the tool itself).
 * @returns {string} The trimmed stdout, or '' when the read fails or overruns.
 */
function readProcessTable(file, args) {
  try {
    const result = run(file, args, { timeout: COLLECT_LOOKUP_TIMEOUT_MS });
    return result.status === 0 ? result.stdout.trim() : '';
  } catch {
    return '';
  }
}

/**
 * The two shapes a lane's temp dir can wear on a command line: the path the
 * lane holds, and the one the OS hands its children (macOS resolves /var to
 * /private/var the moment the emulator reads its own cwd).
 * @param {string} dir - The lane's temp project dir.
 * @returns {string[]}
 */
function dirForms(dir) {
  try {
    return [...new Set([dir, realpathSync(dir)])];
  } catch {
    return [dir];
  }
}

/**
 * Collect the java emulator this lane's CLI left behind, out of the group
 * signal's reach. OWNERSHIP IS PROVEN, NEVER ASSUMED: a pid is this lane's only
 * when its command line carries BOTH this lane's `--project_id` AND its temp dir.
 * The id alone also names a parallel run's live emulator, so that one is REPORTED
 * and left running.
 * @param {object} options - The lane's identity.
 * @param {string} options.projectId - The demo-* project this lane's emulator serves.
 * @param {string} options.dir - The lane's throwaway project dir.
 * @param {number} [options.graceMs] - How long SIGTERM gets before SIGKILL.
 * @returns {Promise<{collected: number[], spared: number[]}>} What died, and what was left alone.
 */
async function collectStrayEmulators({ projectId, dir, graceMs = COLLECT_GRACE_MS }) {
  const forms = dirForms(dir);
  // pid 0 is not a pid: it is "every process in MY group", and a `map(Number)`
  // over an empty read hands it right to the kill below.
  const candidates = readProcessTable('pgrep', ['-f', projectId])
    .split('\n')
    .map(Number)
    .filter((pid) => Number.isInteger(pid) && pid > 0 && pid !== process.pid);

  const owned = [];
  const spared = [];

  for (const pid of candidates) {
    // The flag and its value as SEPARATE argv words: a substring would read
    // `--project_id demo-omega-x-2` as a match for `demo-omega-x`.
    const argv = readProcessTable('ps', ['-o', 'command=', '-p', String(pid)]).split(/\s+/);
    const flag = argv.indexOf('--project_id');
    if (flag === -1 || argv[flag + 1] !== projectId) {
      continue;
    }

    const command = argv.join(' ');

    if (!forms.some((form) => command.includes(form))) {
      spared.push(pid);
      continue;
    }

    owned.push(pid);
  }

  // A pid still alive after the force is not collected.
  const { left } = await endProcesses(owned, { grace: graceMs });
  const collected = owned.filter((pid) => !left.includes(pid));

  if (collected.length) {
    console.warn(`${LOG_TAG} collected ${collected.length} leaked ${projectId} emulator(s): ${collected.join(', ')}`);
  }

  if (spared.length) {
    console.warn(`${LOG_TAG} left ${spared.length} ${projectId} emulator(s) this lane cannot prove are its own: ${spared.join(', ')}`);
  }

  return { collected, spared };
}

/**
 * Stop a lane's emulator for good: signal the CLI's process group, then collect
 * the detached java emulator the group signal cannot reach.
 *
 * @param {import('node:child_process').ChildProcess} child - A group leader (spawned `detached: true`).
 * @param {object} [options] - Teardown options.
 * @param {number} [options.hardKillAfterMs] - How long SIGTERM gets before SIGKILL.
 * @param {{projectId: string, dir: string}} [options.collect] - The lane identity the collection pass proves ownership with.
 * @returns {Promise<{collected: number[], spared: number[]}>} What the collection pass killed, and what it left alone.
 */
async function stopProcessGroup(child, { hardKillAfterMs = HARD_KILL_AFTER_MS, collect = null } = {}) {
  await signalGroup(child, hardKillAfterMs);

  if (!collect) {
    return { collected: [], spared: [] };
  }

  return collectStrayEmulators(collect);
}

// How a port that was free when it was picked and taken by the boot's own bind is worded: by the
// CLI's look at it before the boot, and by a bind that failed.
const LOST_PORT = /Port \d+ is not open|address already in use/i;

// All the CLI prints for a bind of its own that failed. Only the logs in the boot's dir name the bind:
// the CLI's debug log one of its own, the java emulator's log Firestore's.
const CLI_ERROR = 'An unexpected error has occurred';
const BIND_LOGS = ['firebase-debug.log', 'firestore-debug.log'];

/** The lines of a dead boot's logs that name a bind that failed. */
function failedBinds(dir) {
  return BIND_LOGS.flatMap((name) => (jetpack.read(join(dir, name)) || '').split('\n')).filter((line) => LOST_PORT.test(line));
}

/**
 * Whether another program holds a port of a boot the CLI calls ready. The CLI takes whatever answers on
 * a port for its own emulator, and exits a moment later. It prints a failed bind of its own ahead of its
 * ready line; the java emulator's fails after it, so Firestore is asked for the answer only it gives.
 * @param {string} printed - What the CLI printed, its ready line included.
 * @param {number} firestorePort
 * @returns {Promise<boolean>}
 */
async function lostPort(printed, firestorePort) {
  if (printed.includes(CLI_ERROR)) return true;
  try {
    const { text } = await send(`http://127.0.0.1:${firestorePort}/`, { method: 'GET', headers: {} });
    return text.trim() !== 'Ok';
  } catch (error) {
    // A refused connection is a port nobody holds; any other fault is some program's
    return error.code !== 'ECONNREFUSED';
  }
}

/**
 * Boot Firestore and Auth emulators in a throwaway project dir of their own. A boot that
 * loses a port to another program is tried again on other ports, MAX_BOOTS boots in all.
 *
 * @param {object} options - Which emulators to boot.
 * @param {string} options.projectId - The demo-* project the emulators start on.
 * @param {string} options.prefix - Temp-dir prefix, so a stray dir names its lane.
 * @returns {Promise<{ firestorePort: number, authPort: number, documentsUrl: (projectId: string) => string, dir: string, stop: Function }>}
 *   `documentsUrl` is where one project's documents stand.
 */
async function startEmulator(options) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await boot(options);
    } catch (error) {
      if (attempt === MAX_BOOTS || !LOST_PORT.test(error.message)) throw error;
      console.warn(`${LOG_TAG} ${options.projectId} lost a port while it booted; boot ${attempt + 1} of ${MAX_BOOTS} is on others`);
    }
  }
}

// The ports every boot of this process took: none is given to a second one.
const taken = new Set();

/** One boot of `startEmulator`, as it documents. */
async function boot({ projectId, prefix }) {
  const host = '127.0.0.1';
  const { firestore, websocket, auth, hub, logging } = CLASSIC_PORTS;
  // Every port is named, so the CLI picks none by itself, and each is this suite's until its process ends
  const { ports } = await resolvePorts({ wanted: { firestore, websocket, auth, hub, logging }, claimed: taken, env: { OMEGA_TEST_PORTS: 'true' } });
  const { firestore: firestorePort, auth: authPort } = ports;
  const dir = mkTmp(prefix);

  jetpack.write(join(dir, 'firebase.json'), {
    emulators: {
      firestore: { host, port: firestorePort, websocketPort: ports.websocket },
      auth: { host, port: authPort },
      hub: { host, port: ports.hub },
      logging: { host, port: ports.logging },
      ui: { enabled: false },
      // A suite's cases each take a project of their own
      singleProjectMode: false,
    },
    firestore: { rules: 'firestore.rules' },
  });
  // Client access is denied as the real projects' rules deny it: a service account
  // passes them, and a suite whose page reads as a client puts rules of its own.
  jetpack.write(
    join(dir, 'firestore.rules'),
    'rules_version = "2";\nservice cloud.firestore {\n  match /databases/{db}/documents {\n    match /{document=**} { allow read, write: if false; }\n  }\n}\n',
  );

  const child = spawn(
    'firebase',
    ['emulators:start', '--only', 'firestore,auth', '--project', projectId],
    { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'], detached: true },
  );

  let printed = '';
  const ready = new Promise((resolve) => {
    const watch = (chunk) => {
      printed += chunk;
      if (printed.includes('All emulators ready')) resolve();
    };
    child.stdout.on('data', watch);
    child.stderr.on('data', watch);
  });

  let timer;
  const failed = new Promise((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`The emulators never reported ready in ${READY_TIMEOUT_MS}ms:\n${printed}`)),
      READY_TIMEOUT_MS,
    );
    child.on('exit', (code) => reject(new Error(`The emulators exited with code ${code}:\n${[printed, ...failedBinds(dir)].join('\n')}`)));
  });

  const stop = () => stopProcessGroup(child, { collect: { projectId, dir } });
  try {
    const lost = await Promise.race([failed, ready.then(() => lostPort(printed, firestorePort))]);
    // The CLI's exit rejects, with the port it lost
    if (lost) await failed;
  } catch (error) {
    // The caller gets no `stop` from a boot that failed
    await stop();
    throw error;
  } finally {
    clearTimeout(timer);
  }

  const documentsUrl = (id) => `http://${host}:${firestorePort}/v1/projects/${id}/databases/(default)/documents`;
  return { firestorePort, authPort, documentsUrl, dir, stop };
}

module.exports = {
  collectStrayEmulators, startEmulator, stopProcessGroup, startFirebase, OWNER, send, ask, seed, read,
  handOn, TOKEN, LOOKUP, LISTEN, NETWORK_CHECK,
};
