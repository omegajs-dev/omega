/**
 * The throwaway Firestore and Auth emulators a suite file boots: free ports, one
 * temp project dir, the suite's own calls as an owner, a teardown that lets node exit.
 * The manager's suites drive its services against them, the client's a page's Firebase SDK.
 *
 * The child is its own process GROUP: a SIGTERM to the CLI's pid alone leaves a
 * holder of these pipes open, and node never exits. firebase-tools spawns the java
 * emulator detached in a group of its own, out of any group signal's reach, so the
 * stop path ends in collectStrayEmulators.
 *
 * The lanes SKIP (never fail) without the firebase CLI or a JVM.
 */
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { realpathSync } = require('node:fs');
const http = require('node:http');
const { join } = require('node:path');
const jetpack = require('fs-jetpack');
const { mkTmp, run, endTree } = require('workkit-core/test');
const { freePort } = require('./free-port.js');
const { encodeFields } = require('../firestore-values.js');
const { missingMachineTools, machineToolLine } = require('../machine-tools.js');
const { endProcesses } = require('../process-tree.js');

const LOG_TAG = '[@omega.js/devkit:test:emulator]';

const READY_TIMEOUT_MS = Number(process.env.OMEGA_EMULATOR_READY_TIMEOUT || 180000);
const HARD_KILL_AFTER_MS = 15000;
const COLLECT_LOOKUP_TIMEOUT_MS = 5000;
const COLLECT_GRACE_MS = 2000;

// ─── Tool availability ───────────────────────────────────────────────────────

/**
 * The options of a `describe` or case that needs the emulators: a `skip` naming the missing
 * tool, else nothing. `skip` is ABSENT when it can run, since node marks `skip: null` as skipped.
 * @returns {{ skip?: string }}
 */
function onEmulator() {
  const misses = missingMachineTools([{ name: 'backend', type: 'backend' }]);
  return misses.length > 0 ? { skip: misses.map(machineToolLine).join('; ') } : {};
}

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

// How the CLI words a port that was free when `freePort` looked and taken by its own bind. A java
// emulator's failed bind names no port in this output, so that boot is not tried again.
const LOST_PORT = /EADDRINUSE|Port \d+ is not open/;

/**
 * Boot Firestore and Auth emulators in a throwaway project dir of their own. A boot that
 * loses a port to another program is tried once more, on other ports.
 *
 * @param {object} options - Which emulators to boot.
 * @param {string} options.projectId - The demo-* project the emulators start on.
 * @param {string} options.prefix - Temp-dir prefix, so a stray dir names its lane.
 * @returns {Promise<{ firestorePort: number, authPort: number, documentsUrl: (projectId: string) => string, dir: string, stop: Function }>}
 *   `documentsUrl` is where one project's documents stand.
 */
async function startEmulator(options) {
  try {
    return await boot(options);
  } catch (error) {
    if (!LOST_PORT.test(error.message)) throw error;
    console.warn(`${LOG_TAG} ${options.projectId} lost a port while it booted; once more on others`);
    return boot(options);
  }
}

/** One boot of `startEmulator`, as it documents. */
async function boot({ projectId, prefix }) {
  const host = '127.0.0.1';
  // Every port is named, asked for at once so no two match: the CLI's defaults are another run's
  const [firestorePort, websocketPort, authPort, hubPort, loggingPort] = await Promise.all(Array.from({ length: 5 }, freePort));
  const dir = mkTmp(prefix);

  jetpack.write(join(dir, 'firebase.json'), {
    emulators: {
      firestore: { host, port: firestorePort, websocketPort },
      auth: { host, port: authPort },
      hub: { host, port: hubPort },
      logging: { host, port: loggingPort },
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

  const output = [];
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`The emulators never reported ready in ${READY_TIMEOUT_MS}ms:\n${output.join('')}`)),
      READY_TIMEOUT_MS,
    );

    const watch = (chunk) => {
      output.push(String(chunk));
      if (output.join('').includes('All emulators ready')) {
        clearTimeout(timer);
        resolve();
      }
    };

    child.stdout.on('data', watch);
    child.stderr.on('data', watch);
    child.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`The emulators exited with code ${code}:\n${output.join('')}`));
    });
  });

  const stop = () => stopProcessGroup(child, { collect: { projectId, dir } });
  try {
    await ready;
  } catch (error) {
    // The caller gets no `stop` from a boot that failed
    await stop();
    throw error;
  }

  const documentsUrl = (id) => `http://${host}:${firestorePort}/v1/projects/${id}/databases/(default)/documents`;
  return { firestorePort, authPort, documentsUrl, dir, stop };
}

module.exports = { collectStrayEmulators, onEmulator, startEmulator, stopProcessGroup, OWNER, send, ask, seed };
