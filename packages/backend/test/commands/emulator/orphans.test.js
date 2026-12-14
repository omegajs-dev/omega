/**
 * Test: every emulator boot reaps the machine's ORPHANED emulator-family
 * processes (runtime workers, hubs and jars reparented to PID 1) before it
 * claims a port, which neither the port-driven nor the record-driven reap sees.
 * The verdict is pure and the sweep reads the world through seams, so each case
 * states a process table (rows from `ps -A -o pid=,ppid=,uid=,command=`; BUILT
 * rows are shapes not running at the snapshot) and reads back what would have
 * been signalled. The one real-process drill at the bottom orphans its own idle
 * node and runs the REAL sweep; its `kill` seam signals only this file's pids.
 *
 * Run (from packages/backend): npm test -- test/commands/emulator/orphans.test.js
 */

// Libraries
const os = require('os');
const net = require('net');
const path = require('path');
const childProcess = require('child_process');
const jetpack = require('fs-jetpack');

const EmulatorCommand = require('../../../dist/cli/commands/emulator.js');
const orphans = require('../../../dist/cli/commands/emulator-orphans.js');
const { CLASSIC_PORTS, isPortFree } = require('../../../dist/vendor/config/ports.js');
const { writeJson } = require('../../../dist/vendor/devkit/write-json.js');
const { STOP_GRACE_MS } = require('../../../dist/vendor/devkit/process-tree.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

const { parseProcessTable, isOrphanedEmulatorFamily, describeFamilyMember, reapMachineOrphans } = orphans;

// This user, and somebody else (root owns half the rows in any snapshot).
const UID = 501;
const OTHER_UID = 0;

// Where an orphan lands, and two live parents: this session's own boot, and a
// terminal a developer typed `firebase emulators:start` into.
const ORPHANED = 1;

// Every temp root the drill writes carries this, and it is the ONLY thing the
// drill will send a real signal to.
const DRILL_MARKER = 'omega-orphan-drill-';
const OUR_BOOT = 34965;
const A_TERMINAL = 51900;

// ─── REAL rows, as ps prints them (ppid varies per case) ───

// The hub, both shapes: the bin on PATH, and (BUILT) firebase-tools' own entry
// file, the form an `emulators:exec` lane runs.
const HUB = 'node /Users/ian/.nvm/versions/node/v24.15.0/bin/firebase emulators:start --only functions,firestore,auth,database,hosting,pubsub';
const HUB_TOOLS_ENTRY = 'node /Users/ian/.nvm/versions/node/v22.22.1/lib/node_modules/firebase-tools/lib/bin/firebase.js emulators:exec --project demo-other-brand npm test';

// The functions worker. Any node install on the machine can have started one, so
// no path or version can be part of the match.
const WORKER = '/Users/ian/.nvm/versions/node/v22.22.1/bin/node /Users/ian/.nvm/versions/node/v22.22.1/lib/node_modules/firebase-tools/lib/emulator/functionsEmulatorRuntime';

// The functions DISCOVERY server: firebase-tools spawns the functions source's
// own `firebase-functions` bin with a random 8000-8999 PORT, reads the manifest
// off it, then asks it to quit. A hub killed inside that window leaves it with no
// parent and no timer: ppid 1, holding its port for days.
const DISCOVERY = 'node targets/backend/node_modules/.bin/firebase-functions targets/backend/dist';
// BUILT: the file that bin is a symlink to, the form a run through the entry
// file itself prints.
const DISCOVERY_ENTRY = '/Users/ian/.nvm/versions/node/v24.15.0/bin/node /Users/ian/Developer/Repositories/StreamForge-App/switchboard/targets/backend/node_modules/firebase-functions/lib/bin/firebase-functions.js /Users/ian/Developer/Repositories/StreamForge-App/switchboard/targets/backend/dist';
// BUILT: the same spawn from a backend target that IS the cwd, so firebase-tools
// hands it a bare-relative source dir and nothing precedes `node_modules`.
const DISCOVERY_RELATIVE = 'node node_modules/.bin/firebase-functions dist';

// The jars, from the hub that survived on port 4402. The firestore one carries
// `--database-edition standard`, so a naive name match calls it the database.
const FIRESTORE_JAR = 'java -Dgoogle.cloud_firestore.debug_log_level=FINE -Duser.language=en -jar /Users/ian/.cache/firebase/emulators/cloud-firestore-emulator-v1.21.0.jar --host 127.0.0.1 --port 9152 --websocket_port 9150 --database-edition standard --project_id demo-other-brand --single_project_mode true';
const DATABASE_JAR = 'java -Duser.language=en -jar /Users/ian/.cache/firebase/emulators/firebase-database-emulator-v4.11.2.jar --host 127.0.0.1 --port 9153 --functions_emulator_port 9155';
const PUBSUB_JAR = 'java -jar /Users/ian/.cache/firebase/emulators/pubsub-emulator-0.8.34/pubsub-emulator/lib/cloud-pubsub-emulator-0.8.34-all.jar --host=127.0.0.1 --port=9154';
// BUILT: the storage rules runtime, and a jar the emulator cache grows later.
const STORAGE_JAR = 'java -jar /Users/ian/.cache/firebase/emulators/cloud-storage-rules-runtime-v1.1.3.jar';
const UNKNOWN_JAR = 'java -jar /Users/ian/.cache/firebase/emulators/some-future-emulator-v1.0.0.jar --port 9160';

// Puppeteer's browser: the temp profile name is the whole signal — only
// puppeteer ever creates a `puppeteer_dev_chrome_profile-` directory.
const PUPPETEER_CHROME = '/Users/ian/.cache/puppeteer/chrome/mac_arm-140.0.7339.80/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing --allow-pre-commit-input --disable-background-networking --headless=new --user-data-dir=/var/folders/gx/7g25kfls0c96yfb6nt3bsg1m0000gn/T/puppeteer_dev_chrome_profile-a1B2c3 --remote-debugging-port=0';

// ─── REAL rows that must survive, even at PID 1 ───

const USER_CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
// BUILT. devkit's port-hold and boot-child are LIBRARY modules a lane requires
// in-process — they are never a spawned argv, so a command line naming one is
// always somebody else reading the file (an editor, a grep, a node -e).
const EDITOR_ON_PORT_HOLD = '/Applications/Visual Studio Code.app/Contents/MacOS/Electron /Users/ian/Developer/Repositories/Omega/omega/packages/devkit/src/test/port-hold.js';
// BUILT. An editor sitting on the discovery server's own bin file, and one on a
// source file of the same package: a command line that NAMES `firebase-functions`
// is not a node running it.
const EDITOR_ON_DISCOVERY_BIN = '/Applications/Visual Studio Code.app/Contents/MacOS/Electron /Users/ian/Developer/Repositories/StreamForge-App/switchboard/targets/backend/node_modules/firebase-functions/lib/bin/firebase-functions.js';
const EDITOR_ON_FUNCTIONS_SOURCE = '/Applications/Visual Studio Code.app/Contents/MacOS/Electron /Users/ian/Developer/Repositories/StreamForge-App/switchboard/targets/backend/node_modules/firebase-functions/lib/common/providers/https.js';
const OMEGA_CLI = 'node /Users/ian/Developer/Repositories/Omega/omega/node_modules/.bin/omega emulator';
const MGR_CLI = 'node /Users/ian/Developer/Repositories/Omega/omega/node_modules/.bin/mgr dev';
const FIREBASE_DEPLOY = 'node /Users/ian/.nvm/versions/node/v24.15.0/bin/firebase deploy --only functions --project omegajs';
// The reload watcher: it runs with PPID 1 while its session is very much alive,
// and its argv names firebase paths — the row the loose name regex killed.
const RELOAD_WATCHER = 'node /Users/ian/.nvm/versions/node/v22.22.1/bin/nodemon --on-change-only --delay 1 --watch /Users/ian/Developer/Repositories/Omega/omega/packages/backend/src --ext js,json --exec node -e "fs.writeFileSync(\'/Users/ian/Developer/Repositories/Omega/omega/brands/sandbox-brand/targets/backend/.temp/emulator.log.reset\',\'\')"';

/**
 * A fixture process table plus the seams the sweep reads the world through.
 *
 * `readTable` renders the rows exactly as `ps -A -o pid=,ppid=,uid=,command=`
 * does, `readProcess` is the per-pid re-read the escalation proves itself with,
 * `kill` is the signal, and `isFree` is the port probe — so a case states what
 * is running and reads back what would have been signalled. Nothing leaves this
 * process.
 * @param {object} table - pid → { ppid, uid, command } as ps would report it.
 * @param {object} [options]
 * @param {Function} [options.afterTerm] - What SIGTERM does (default: it exits).
 * @param {number[]} [options.busyPorts] - Ports the probe reports as still held.
 */
function processTable(table, { afterTerm, busyPorts = [] } = {}) {
  const live = new Map(Object.entries(table).map(([pid, row]) => [Number(pid), { uid: UID, ...row }]));
  const signals = [];
  const probed = [];

  return {
    signals: signals,
    probed: probed,
    live: live,
    signalled: (pid) => signals.filter((entry) => entry.pid === Number(pid)).map((entry) => entry.signal),
    seams: {
      uid: UID,
      graceMs: 50,
      readTable: () => [...live.entries()].map(([pid, row]) => `  ${pid}  ${row.ppid}  ${row.uid} ${row.command}`).join('\n'),
      readProcess: (pid) => {
        const row = live.get(Number(pid));

        return row ? { pid: Number(pid), ppid: row.ppid, uid: row.uid, command: row.command } : null;
      },
      kill: (pid, signal) => {
        signals.push({ pid: Number(pid), signal: signal });

        if (signal === 'SIGTERM') {
          (afterTerm || ((target, rows) => rows.delete(target)))(Number(pid), live);
        } else {
          live.delete(Number(pid));
        }
      },
      isFree: async (port) => {
        probed.push(port);

        return !busyPorts.includes(port);
      },
    },
  };
}

/** A row as ps prints it, for the pure-verdict cases. */
function row(pid, ppid, command, uid = UID) {
  return { pid: pid, ppid: ppid, uid: uid, command: command };
}

/**
 * The idle stand-in for a functions worker: a real node process whose argv path
 * is the family shape, so the REAL matcher sees a REAL row for it.
 * @param {string} dir - The temp root to write it under.
 * @returns {string} The script path.
 */
function writeWorkerScript(dir) {
  const script = path.join(dir, 'firebase-tools', 'lib', 'emulator', 'functionsEmulatorRuntime.js');

  jetpack.write(script, 'setInterval(() => {}, 1000);\n');

  return script;
}

/** Every live pid whose command line contains `needle`, from the real `ps`. */
function livePidsRunning(needle) {
  return parseProcessTable(orphans.readProcessTableText())
    .filter((entry) => entry.command.includes(needle))
    .map((entry) => entry.pid);
}

describe('machine-wide reap of orphaned emulator-family processes', () => {
  // ─── the snapshot ───
  test('a-real-ps-snapshot-parses-into-rows', async () => {
    const text = [
      `    1     0     0 /sbin/launchd`,
      `73529     1   501 ${FIRESTORE_JAR}`,
      `74155   ${OUR_BOOT}   501 ${PUBSUB_JAR}`,
      ``,
      `garbage line with no numbers`,
    ].join('\n');

    const rows = parseProcessTable(text);

    assert.strictEqual(rows.length, 3, 'blank and unparseable lines are dropped, never guessed at');
    assert.deepStrictEqual(rows[0], { pid: 1, ppid: 0, uid: 0, command: '/sbin/launchd' });
    assert.strictEqual(rows[1].pid, 73529);
    assert.strictEqual(rows[1].ppid, 1);
    assert.strictEqual(rows[1].uid, 501);
    assert.strictEqual(rows[1].command, FIRESTORE_JAR, 'the command keeps every flag and space it was printed with');
    assert.strictEqual(rows[2].ppid, OUR_BOOT);
    assert.deepStrictEqual(parseProcessTable(''), []);
    assert.deepStrictEqual(parseProcessTable(null), []);
  });

  // ─── the two proofs: orphaned AND family ───
  test('this-sessions-live-stack-is-untouched', async () => {
    // Every member of a LIVE stack hangs off the boot that spawned it, so
    // the sweep never considers it: the boot cannot eat its own tail.
    assert.strictEqual(isOrphanedEmulatorFamily(row(37088, OUR_BOOT, FIRESTORE_JAR), UID), false);
    assert.strictEqual(isOrphanedEmulatorFamily(row(37360, OUR_BOOT, PUBSUB_JAR), UID), false);
    assert.strictEqual(isOrphanedEmulatorFamily(row(37361, OUR_BOOT, WORKER), UID), false);
  });

  test('a-hand-run-hub-in-a-terminal-is-untouched', async () => {
    // A developer typed `firebase emulators:start` in a shell that is still
    // open: the shell is its parent, so it is nobody's leftover.
    assert.strictEqual(isOrphanedEmulatorFamily(row(51901, A_TERMINAL, HUB), UID), false);
  });

  test('another-uid-is-never-a-candidate', async () => {
    // Same row, same PID 1, a different owner. Signalling it would fail
    // anyway, but the verdict is the gate, not the OS's refusal.
    assert.strictEqual(isOrphanedEmulatorFamily(row(73529, ORPHANED, FIRESTORE_JAR, OTHER_UID), UID), false);
    assert.strictEqual(isOrphanedEmulatorFamily(row(73529, ORPHANED, FIRESTORE_JAR), undefined), false, 'no uid of our own proves nothing');
  });

  test('a-functions-workers-orphan-is-reaped-whatever-node-installed-it', async () => {
    // A firebase-tools from a node version this run is not on: no path and no
    // version is part of the match.
    assert.strictEqual(isOrphanedEmulatorFamily(row(38483, ORPHANED, WORKER), UID), true);
  });

  test('the-discovery-servers-orphan-is-reaped-in-both-its-shapes', async () => {
    // The hub that spawned it went down inside its 10s quit window, so
    // nothing is left to ask it to leave and nothing but this sweep can
    // reach it.
    assert.strictEqual(isOrphanedEmulatorFamily(row(38500, ORPHANED, DISCOVERY), UID), true);
    assert.strictEqual(isOrphanedEmulatorFamily(row(38501, ORPHANED, DISCOVERY_ENTRY), UID), true);
    assert.strictEqual(isOrphanedEmulatorFamily(row(38504, ORPHANED, DISCOVERY_RELATIVE), UID), true, 'a bare-relative source dir puts nothing at all before `node_modules`');
  });

  test('a-discovery-server-under-a-living-hub-is-untouched', async () => {
    // Same parentage rule as the worker: while the hub that spawned it is
    // alive, the hub owns its teardown and the sweep never considers it.
    assert.strictEqual(isOrphanedEmulatorFamily(row(38502, OUR_BOOT, DISCOVERY), UID), false);
    assert.strictEqual(isOrphanedEmulatorFamily(row(38503, A_TERMINAL, DISCOVERY_ENTRY), UID), false);
  });

  test('a-command-that-merely-names-firebase-functions-survives-the-sweep', async () => {
    // The match is a node RUNNING the
    // bin, so an editor holding that very file open is not family, and
    // neither is anything else naming the package.
    assert.strictEqual(isOrphanedEmulatorFamily(row(60009, ORPHANED, EDITOR_ON_DISCOVERY_BIN), UID), false);
    assert.strictEqual(isOrphanedEmulatorFamily(row(60010, ORPHANED, EDITOR_ON_FUNCTIONS_SOURCE), UID), false);
    assert.strictEqual(describeFamilyMember(EDITOR_ON_DISCOVERY_BIN), null);
    assert.strictEqual(describeFamilyMember(EDITOR_ON_FUNCTIONS_SOURCE), null);
  });

  test('a-bumped-port-hub-and-every-jar-under-it-are-reaped', async () => {
    // The hub sat on 4402, so no port this run wants could ever reach it,
    // and it named another brand's project, which stops mattering the
    // moment its parent is gone.
    assert.strictEqual(isOrphanedEmulatorFamily(row(38400, ORPHANED, HUB), UID), true);
    assert.strictEqual(isOrphanedEmulatorFamily(row(38401, ORPHANED, HUB_TOOLS_ENTRY), UID), true);
    assert.strictEqual(isOrphanedEmulatorFamily(row(73529, ORPHANED, FIRESTORE_JAR), UID), true);
    assert.strictEqual(isOrphanedEmulatorFamily(row(73530, ORPHANED, DATABASE_JAR), UID), true);
    assert.strictEqual(isOrphanedEmulatorFamily(row(74155, ORPHANED, PUBSUB_JAR), UID), true);
    assert.strictEqual(isOrphanedEmulatorFamily(row(74156, ORPHANED, STORAGE_JAR), UID), true);
  });

  test('puppeteers-headless-browser-is-family', async () => {
    // A lane's chrome outlives the lane exactly as the jars do, and its
    // throwaway profile directory is the only thing that says so.
    assert.strictEqual(isOrphanedEmulatorFamily(row(41003, ORPHANED, PUPPETEER_CHROME), UID), true);
  });

  test('the-reload-watcher-survives-the-sweep', async () => {
    // nodemon runs at PID 1 with a LIVE session behind it, and its argv
    // names firebase paths. The strict family match is the whole reason it
    // lives: it is not a hub, a worker, a jar, a helper or a browser.
    assert.strictEqual(isOrphanedEmulatorFamily(row(60001, ORPHANED, RELOAD_WATCHER), UID), false);
    assert.strictEqual(describeFamilyMember(RELOAD_WATCHER), null);
  });

  test('the-cli-a-deploy-and-a-users-browser-survive-the-sweep', async () => {
    // `omega emulator` is the process running this very sweep; `firebase
    // deploy` is a live publish; a Chrome launched from Finder has PID 1
    // for a parent and no puppeteer profile.
    assert.strictEqual(isOrphanedEmulatorFamily(row(60002, ORPHANED, OMEGA_CLI), UID), false);
    assert.strictEqual(isOrphanedEmulatorFamily(row(60003, ORPHANED, MGR_CLI), UID), false);
    assert.strictEqual(isOrphanedEmulatorFamily(row(60004, ORPHANED, FIREBASE_DEPLOY), UID), false);
    assert.strictEqual(isOrphanedEmulatorFamily(row(60005, ORPHANED, USER_CHROME), UID), false);
    assert.strictEqual(isOrphanedEmulatorFamily(row(60006, ORPHANED, 'node /Users/ian/some-other-tool/server.js'), UID), false);
    assert.strictEqual(isOrphanedEmulatorFamily(row(60007, ORPHANED, 'java -jar /Users/ian/Developer/tools/some-app.jar'), UID), false, 'a jar outside the firebase emulator cache is somebody else\'s');
    assert.strictEqual(isOrphanedEmulatorFamily(row(60008, ORPHANED, EDITOR_ON_PORT_HOLD), UID), false, "a devkit lane helper is a library module, so a process NAMING one is never running one");
  });

  test('init-itself-is-never-a-candidate', async () => {
    assert.strictEqual(isOrphanedEmulatorFamily(row(1, 0, '/sbin/launchd'), UID), false);
    assert.strictEqual(isOrphanedEmulatorFamily(row(NaN, ORPHANED, WORKER), UID), false);
    assert.strictEqual(isOrphanedEmulatorFamily(undefined, UID), false);
  });

  // ─── the short label the log prints ───
  test('every-family-member-has-a-short-name', async () => {
    assert.strictEqual(describeFamilyMember(HUB), 'firebase hub');
    assert.strictEqual(describeFamilyMember(HUB_TOOLS_ENTRY), 'firebase hub');
    assert.strictEqual(describeFamilyMember(WORKER), 'functions worker');
    assert.strictEqual(describeFamilyMember(DISCOVERY), 'functions discovery server');
    assert.strictEqual(describeFamilyMember(DISCOVERY_ENTRY), 'functions discovery server');
    assert.strictEqual(describeFamilyMember(FIRESTORE_JAR), 'firestore jar', 'the firestore jar names a database edition: the JAR decides, not the argv');
    assert.strictEqual(describeFamilyMember(DATABASE_JAR), 'database jar');
    assert.strictEqual(describeFamilyMember(PUBSUB_JAR), 'pubsub jar');
    assert.strictEqual(describeFamilyMember(STORAGE_JAR), 'storage jar');
    assert.strictEqual(describeFamilyMember(UNKNOWN_JAR), 'emulator jar', 'a jar the cache grows tomorrow is still an emulator jar');
    assert.strictEqual(describeFamilyMember(PUPPETEER_CHROME), 'puppeteer chrome');
    assert.strictEqual(describeFamilyMember(USER_CHROME), null);
    assert.strictEqual(describeFamilyMember(EDITOR_ON_PORT_HOLD), null);
  });

  // ─── the sweep ───
  test('the-sweep-signals-every-orphan-and-nothing-else', async () => {
    const table = processTable({
      73529: { ppid: ORPHANED, command: FIRESTORE_JAR },
      74155: { ppid: ORPHANED, command: PUBSUB_JAR },
      38483: { ppid: ORPHANED, command: WORKER },
      37088: { ppid: OUR_BOOT, command: FIRESTORE_JAR },
      60001: { ppid: ORPHANED, command: RELOAD_WATCHER },
      60002: { ppid: ORPHANED, command: FIRESTORE_JAR, uid: OTHER_UID },
    });

    const result = await reapMachineOrphans(table.seams);

    assert.deepStrictEqual(result.reaped.map((entry) => entry.pid).sort(), [38483, 73529, 74155]);
    assert.deepStrictEqual(result.killed, [], 'everything left on the first signal');
    assert.deepStrictEqual(table.signals.map((entry) => entry.signal), ['SIGTERM', 'SIGTERM', 'SIGTERM']);
    assert.deepStrictEqual(table.signalled(37088), [], "a live stack's jar is never signalled");
    assert.deepStrictEqual(table.signalled(60001), [], 'the watcher is never signalled');
    assert.deepStrictEqual(table.signalled(60002), [], "another user's jar is never signalled");
  });

  test('only-the-survivors-of-sigterm-are-sigkilled', async () => {
    // Escalation order is the safety story: SIGTERM to everything, and
    // SIGKILL only to what is still standing after the grace window.
    const table = processTable({
      73529: { ppid: ORPHANED, command: FIRESTORE_JAR },
      74155: { ppid: ORPHANED, command: PUBSUB_JAR },
    }, {
      // The firestore jar ignores SIGTERM, as a JVM mid-write does.
      afterTerm: (pid, rows) => { if (pid !== 73529) rows.delete(pid); },
    });

    const result = await reapMachineOrphans(table.seams);

    assert.deepStrictEqual(table.signalled(74155), ['SIGTERM'], 'a process that left needs nothing more');
    assert.deepStrictEqual(table.signalled(73529), ['SIGTERM', 'SIGKILL'], 'the survivor is escalated, in that order');
    assert.deepStrictEqual(result.killed, [73529]);
    assert.deepStrictEqual(result.reaped.map((entry) => entry.pid).sort(), [73529, 74155]);
  });

  test('a-sweep-naming-no-grace-waits-the-one-stop-grace', async (t) => {
    const table = processTable({
      73529: { ppid: ORPHANED, command: FIRESTORE_JAR },
    }, {
      afterTerm: () => {},
    });
    const seams = { ...table.seams };
    delete seams.graceMs;

    // The case moves the clock, a step short enough that no poll of the sweep is skipped.
    const step = 50;
    const forward = async (ms) => {
      for (let moved = 0; moved < ms; moved += step) {
        t.mock.timers.tick(step);
        await new Promise((resolve) => setImmediate(resolve));
      }
    };
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    const swept = reapMachineOrphans(seams);

    await forward(STOP_GRACE_MS - step);
    assert.deepStrictEqual(table.signalled(73529), ['SIGTERM'], 'SIGTERM gets the whole stop grace');

    await forward(step);
    assert.deepStrictEqual(table.signalled(73529), ['SIGTERM', 'SIGKILL'], 'and no longer');
    await swept;
  });

  test('a-recycled-pid-is-spared-on-the-re-read', async () => {
    // The grace window is long enough for a number to be freed and handed
    // out again, and there is no apologising to a SIGKILL: the row is read
    // again and must STILL be an orphaned family member.
    const table = processTable({
      73529: { ppid: ORPHANED, command: FIRESTORE_JAR },
    }, {
      afterTerm: (pid, rows) => rows.set(pid, { ppid: A_TERMINAL, uid: UID, command: 'node /Users/ian/some-other-tool/server.js' }),
    });

    const result = await reapMachineOrphans(table.seams);

    assert.deepStrictEqual(table.signalled(73529), ['SIGTERM'], 'the number came back as a stranger: no SIGKILL');
    assert.deepStrictEqual(result.killed, []);
    assert.deepStrictEqual(result.reaped, [], 'nothing of ours went down, so nothing is reported reaped');
  });

  test('a-survivor-whose-row-cannot-be-read-is-said-and-spared-and-the-rest-are-forced', async () => {
    const table = processTable({
      73529: { ppid: ORPHANED, command: FIRESTORE_JAR },
      74155: { ppid: ORPHANED, command: PUBSUB_JAR },
    }, { afterTerm: () => {} });
    const lines = [];

    const result = await reapMachineOrphans({
      ...table.seams,
      readProcess: (pid) => {
        if (pid === 73529) throw new Error('process 73529 could not be read: spawn ps EAGAIN');
        return table.seams.readProcess(pid);
      },
      log: (message) => lines.push(message),
    });

    assert.deepStrictEqual(table.signalled(73529), ['SIGTERM']);
    assert.deepStrictEqual(table.signalled(74155), ['SIGTERM', 'SIGKILL']);
    assert.deepStrictEqual(result.reaped.map((entry) => entry.pid), [74155]);
    assert.strictEqual(lines.filter((line) => line.includes('process 73529 could not be read')).length, 1, lines.join('\n'));
  });

  test('the-ports-the-orphans-held-are-waited-on-before-the-boot-continues', async () => {
    // A SIGKILLed JVM holds its listener after kill() returns, and the
    // allocator probes these very ports moments later.
    const table = processTable({
      73529: { ppid: ORPHANED, command: FIRESTORE_JAR },
      74155: { ppid: ORPHANED, command: PUBSUB_JAR },
    });

    await reapMachineOrphans(table.seams);

    assert.deepStrictEqual([...new Set(table.probed)].sort((a, b) => a - b), [9150, 9152, 9154], 'every port the reaped rows published, websocket included');
  });

  test('the-port-wait-resolves-once-a-still-bound-port-frees', async () => {
    // A real listener on an OS-picked port. The probe is the real one; the
    // seam around it lets go of the port the first time it answers busy.
    const server = net.createServer();
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    const answers = [];

    await orphans.waitForPortsReleased([port], {
      isFree: async (candidate) => {
        const free = await isPortFree(candidate);

        answers.push(free);

        if (!free) {
          await new Promise((resolve) => server.close(resolve));
        }

        return free;
      },
    });

    assert.strictEqual(answers[0], false, 'the port was still bound when the wait began');
    assert.strictEqual(answers[answers.length - 1], true, 'the wait ended on the port answering free');
  });

  test('the-emulator-commands-reap-waits-through-the-one-exported-port-wait', async () => {
    // The boot's record-driven reap waits on the ports it freed. It does so
    // through this module's export, so the poll loop has one home.
    const projectDir = jetpack.tmpDir({ prefix: 'omega-orphan-wait-' }).cwd();
    const command = new EmulatorCommand({ firebaseProjectPath: projectDir, argv: {}, options: {} });
    const calls = [];
    const shared = orphans.waitForPortsReleased;

    command.log = () => {};
    command.logWarning = () => {};
    writeJson(command.getTempPath('emulator-pids.json'), {
      pids: [4001, 4002],
      projectId: 'demo-other-brand',
      rootPid: 4001,
      ports: { firestore: 48152 },
      startedAt: new Date().toISOString(),
    });

    const live = new Map([[4002, { ppid: ORPHANED, command: FIRESTORE_JAR }]]);
    const seams = {
      readProcess: (pid) => live.get(Number(pid)) || null,
      kill: (pid) => live.delete(Number(pid)),
      isFree: async () => true,
    };

    orphans.waitForPortsReleased = (...args) => {
      calls.push(args[0]);
      return shared(...args);
    };

    try {
      await command.reapStaleRecordedProcesses(command.readEmulatorOwnership(), seams);
    } finally {
      orphans.waitForPortsReleased = shared;
      jetpack.remove(projectDir);
    }

    assert.deepStrictEqual(calls, [[48152]], 'the reap waited on the freed port through the exported wait');
  });

  test('the-shutdown-sweep-looks-at-the-classic-hub-and-storage-ports', async () => {
    // A defaults run owns the shared hub and storage ports, and their
    // numbers have one home: @omega.js/config's CLASSIC_PORTS.
    const projectDir = jetpack.tmpDir({ prefix: 'omega-orphan-sweep-' }).cwd();
    const command = new EmulatorCommand({ firebaseProjectPath: projectDir, argv: {}, options: {} });
    const probed = [];

    command.log = () => {};
    command.logWarning = () => {};

    try {
      await command.terminateOrphanedEmulatorProcesses({ functions: 45001 }, {
        sweepShared: true,
        isFree: async (port) => { probed.push(port); return true; },
        listPids: () => [],
      });
    } finally {
      jetpack.remove(projectDir);
    }

    assert.ok(probed.includes(CLASSIC_PORTS.hub), 'the hub port comes from CLASSIC_PORTS');
    assert.ok(probed.includes(CLASSIC_PORTS.storage), 'the storage port comes from CLASSIC_PORTS');
  });

  test('the-sweep-never-signals-itself-or-its-parent', async () => {
    // No ownership proof stands behind this sweep, so the two numbers it
    // must never signal are named outright: a family-shaped row wearing
    // this very pid would otherwise make the boot kill itself mid-reap.
    const table = processTable({
      [process.pid]: { ppid: ORPHANED, command: FIRESTORE_JAR },
      [process.ppid]: { ppid: ORPHANED, command: WORKER },
      73529: { ppid: ORPHANED, command: PUBSUB_JAR },
    });

    // Not vacuous: both rows clear the verdict, so the guard is the only
    // thing standing between this boot and its own SIGTERM.
    assert.strictEqual(isOrphanedEmulatorFamily(row(process.pid, ORPHANED, FIRESTORE_JAR), UID), true);

    const result = await reapMachineOrphans(table.seams);

    assert.deepStrictEqual(table.signalled(process.pid), [], 'the running boot is never a candidate');
    assert.deepStrictEqual(table.signalled(process.ppid), [], 'nor is whatever launched it');
    assert.deepStrictEqual(result.reaped.map((entry) => entry.pid), [73529], 'the real orphan beside them still goes');
  });

  test('nothing-orphaned-means-no-signal-and-no-probe', async () => {
    const table = processTable({
      37088: { ppid: OUR_BOOT, command: FIRESTORE_JAR },
      60001: { ppid: ORPHANED, command: RELOAD_WATCHER },
    });

    const result = await reapMachineOrphans(table.seams);

    assert.deepStrictEqual(result, { reaped: [], killed: [] });
    assert.deepStrictEqual(table.signals, []);
    assert.deepStrictEqual(table.probed, [], 'a boot with nothing to reap pays for nothing');
  });

  // ─── what the boot prints ───
  test('the-boot-names-every-pid-it-reaped-and-what-it-was', async () => {
    const command = new EmulatorCommand({ firebaseProjectPath: os.tmpdir(), argv: {}, options: {} });
    const lines = [];

    command.log = (message) => lines.push(String(message));

    const table = processTable({
      73529: { ppid: ORPHANED, command: FIRESTORE_JAR },
      74155: { ppid: ORPHANED, command: PUBSUB_JAR },
      38483: { ppid: ORPHANED, command: WORKER },
    });

    await command.reapMachineOrphans(table.seams);

    assert.strictEqual(lines.length, 1, 'one line per boot, not one per pid');
    // Named in table order, which `ps -A` prints by pid.
    assert.match(lines[0], /Reaped 3 orphaned emulator processes left by earlier runs: 38483 functions worker, 73529 firestore jar, 74155 pubsub jar\./);
  });

  test('the-boot-is-silent-when-there-is-nothing-to-reap', async () => {
    const command = new EmulatorCommand({ firebaseProjectPath: os.tmpdir(), argv: {}, options: {} });
    const lines = [];

    command.log = (message) => lines.push(String(message));

    const table = processTable({ 37088: { ppid: OUR_BOOT, command: FIRESTORE_JAR } });

    await command.reapMachineOrphans(table.seams);

    assert.deepStrictEqual(lines, [], 'a clean machine says nothing at all');
  });

  test('a-table-that-cannot-be-read-is-said-and-nothing-is-signalled', async () => {
    const table = processTable({ 73529: { ppid: ORPHANED, command: FIRESTORE_JAR } });
    const lines = [];

    const result = await reapMachineOrphans({
      ...table.seams,
      readTable: () => { throw new Error('the process table could not be read: ps is out of order'); },
      log: (message) => lines.push(message),
    });

    assert.deepStrictEqual(result, { reaped: [], killed: [] });
    assert.deepStrictEqual(table.signals, []);
    assert.strictEqual(lines.length, 1);
    assert.match(lines[0], /ps is out of order/);
  });

  test('a-table-lost-during-the-grace-never-reads-as-gone', async () => {
    // It ignores SIGTERM, and every read after the signal fails.
    const table = processTable({ 73529: { ppid: ORPHANED, command: FIRESTORE_JAR } }, { afterTerm: () => {} });

    const result = await reapMachineOrphans({
      ...table.seams,
      readTable: () => {
        if (table.signals.length > 0) throw new Error('ps is out of order');
        return table.seams.readTable();
      },
    });

    assert.deepStrictEqual(table.signalled(73529), ['SIGTERM', 'SIGKILL'], 'still standing for all the sweep knows, so its own row decides the force');
    assert.deepStrictEqual(result.killed, [73529]);
  });

  test('a-single-reap-and-a-sigkill-read-in-plain-english', async () => {
    const command = new EmulatorCommand({ firebaseProjectPath: os.tmpdir(), argv: {}, options: {} });
    const lines = [];

    command.log = (message) => lines.push(String(message));

    const table = processTable({ 73529: { ppid: ORPHANED, command: FIRESTORE_JAR } }, { afterTerm: () => {} });

    await command.reapMachineOrphans(table.seams);

    // The escalation note sits where every sibling reap line puts it, so
    // the pid list is never read as "this one needed SIGKILL".
    assert.match(lines[0], /Reaped 1 orphaned emulator process left by earlier runs \(1 needed SIGKILL\): 73529 firestore jar\./);
  });

  // ─── the real thing ───
  test('a-real-orphan-is-reaped-and-a-parented-one-survives', async (t) => {
    // The whole chain against the real OS: a real `ps -A`, a real row for a
    // real process, and a real SIGTERM. The script is a plain idling node
    // whose path IS the functions-worker shape.
    const dir = jetpack.tmpDir({ prefix: 'omega-orphan-drill-' }).cwd();
    const script = writeWorkerScript(dir);
    const spared = [];
    let live = null;

    try {
      // The orphan: `sh` exits the moment it has forked, so the node it
      // started reparents to PID 1 with nobody left to tear it down. Its
      // stdio is redirected because execSync waits for the child's pipes to
      // close, and an idling node never closes an inherited one.
      childProcess.execSync(`sh -c 'node ${script} > /dev/null 2>&1 &'`, { stdio: 'ignore' });

      const orphanPid = await t.waitFor(() => {
        const found = parseProcessTable(orphans.readProcessTableText())
          .filter((entry) => entry.command.includes(script) && entry.ppid === 1)
          .map((entry) => entry.pid);

        assert.ok(found.length > 0, 'the drill needs a real orphan to reap');
        return found[0];
      }, { timeout: 10000, interval: 50 });

      // The one it must NOT touch: same command line, live parent (this
      // very process), so the parentage half of the proof spares it.
      live = childProcess.spawn(process.execPath, [script], { stdio: 'ignore' });

      await t.waitFor(() => assert.ok(livePidsRunning(script).includes(live.pid), 'the parented copy is running'), { timeout: 10000, interval: 50 });

      const result = await reapMachineOrphans({
        graceMs: 2000,
        // Machine-wide is the DESIGN, but a test run signals only what
        // THIS FILE spawned: every one of those runs out of a temp root
        // carrying the drill marker. Anything else the sweep matched on
        // this machine is recorded and left standing.
        kill: (pid, signal) => {
          const live = orphans.readProcessRow(pid);

          if (!live || !live.command.includes(DRILL_MARKER)) {
            spared.push({ pid: Number(pid), signal: signal });

            return;
          }

          process.kill(pid, signal);
        },
        // Our idle node binds nothing, and probing real ports is not this
        // drill's business.
        isFree: async () => true,
      });

      assert.ok(result.reaped.some((entry) => entry.pid === orphanPid), 'the real orphan is reported reaped');
      assert.strictEqual(result.reaped.find((entry) => entry.pid === orphanPid).label, 'functions worker');

      await t.waitFor(() => assert.ok(!livePidsRunning(script).includes(orphanPid), 'the real orphan is actually gone'), { timeout: 5000, interval: 50 });
      assert.ok(livePidsRunning(script).includes(live.pid), 'the same shape with a live parent survives the sweep');
      assert.deepStrictEqual(spared.filter((entry) => entry.pid === live.pid), [], 'the parented one was never even signalled');
    } finally {
      if (live) {
        live.kill();
      }

      jetpack.remove(dir);
    }
  });
});
