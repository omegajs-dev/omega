/**
 * Watch timeouts for the rebuild-watching suites in commands/dev/watch/: each
 * polls a built artifact until the watcher rebuilds it. The timeout that makes a
 * solo run fail FAST is the one that flakes under load, so it is DERIVED from this
 * machine's CONTENTION right now, the 1-minute load average per CPU: a run beside
 * other work waits proportionally longer for the watcher. Contention, not a timed
 * build: these fixtures rebuild in the same time idle or loaded, so a timed build
 * says nothing of what makes the WATCHER late. The floor is the solo timeout and
 * the load factor is capped, so a real hang still fails in bounded time.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout } = require('node:timers/promises');
const { mkTmp } = require('@omega.js/web/test');

// The solo floor. No derived timeout is ever shorter than this.
const BASE_REBUILD_TIMEOUT_MS = 30000;

// The ceiling on the contention multiplier. A wedged machine must still reach
// a verdict: 6 × 30s is the longest a hang may hide behind "it was busy".
const MAX_LOAD_FACTOR = 6;

// The gap between polls of the built artifact.
const POLL_MS = 50;

// Consecutive quiet polls (no build running, none started) that mean the
// watch loop is done.
const QUIET_POLLS = 20;

/**
 * How oversubscribed this machine is: runnable work per CPU, floored at 1 (an
 * idle machine buys no extra room) and capped at MAX_LOAD_FACTOR.
 * @param {object} [options]
 * @param {number} [options.load] - 1-minute load average (defaults to the real one)
 * @param {number} [options.cpus] - CPU count (defaults to the real one)
 * @returns {number} the contention multiplier
 */
function loadFactor(options) {
  const { load = os.loadavg()[0], cpus = os.cpus().length } = options || {};
  const measured = load / (cpus || 1);

  return Math.min(MAX_LOAD_FACTOR, Math.max(1, measured));
}

/**
 * The rebuild-watch timeout for this run.
 * @param {object} [options]
 * @param {number} [options.load] - 1-minute load average (defaults to the real one)
 * @param {number} [options.cpus] - CPU count (defaults to the real one)
 * @returns {number} milliseconds
 */
function rebuildTimeoutMs(options) {
  const { load, cpus } = options || {};

  return Math.round(BASE_REBUILD_TIMEOUT_MS * loadFactor({ load, cpus }));
}

/**
 * A watch case's own timeout: the rebuild timeout's ceiling (the floor at the capped
 * load factor) three times over, so a case holding several sequential waits
 * ends on its waits' verdict, never a bare timeout.
 * @returns {number} milliseconds
 */
function caseTimeoutMs() {
  return BASE_REBUILD_TIMEOUT_MS * MAX_LOAD_FACTOR * 3;
}

/**
 * A record of the build events a suite saw, so a timeout can say whether the
 * watcher was working or asleep. Wired to Eleventy's own
 * `eleventy.before`/`eleventy.after`, or to whatever function IS the rebuild.
 * @returns {object} recorder
 */
function buildRecorder() {
  const state = { started: 0, finished: 0, lastEventAt: null, lastEvent: null };

  const note = (event) => {
    state.lastEvent = event;
    state.lastEventAt = Date.now();
  };

  return {
    state,
    onStart() {
      state.started += 1;
      note(`build #${state.started} started`);
    },
    onFinish() {
      state.finished += 1;
      note(`build #${state.finished} finished`);
    },
    /** One line naming the last rebuild event seen, for a failure message. */
    describe() {
      if (!state.lastEvent) {
        return 'no build event was seen at all — the watcher never woke';
      }

      return `last rebuild event: ${state.lastEvent}, ${Date.now() - state.lastEventAt}ms ago (${state.started} started, ${state.finished} finished)`;
    },
  };
}

/**
 * Poll `read()` until it matches `pattern`, to the derived timeout, whose
 * message says whether the machine was loaded or the watcher stopped rebuilding.
 * The optional `nudge` re-fires the SAME edit until a build starts: a fresh watch
 * root's FSEvents stream can miss the first save and never replays it. A rebuild
 * that woke but served stale bytes is never nudged, so it still fails.
 * @param {object} options - each named at its line below
 * @returns {Promise<void>}
 */
async function waitForRebuild(options) {
  const {
    read, // reads the built artifact (a string, or a promise of one)
    pattern, // what the rebuild must produce
    message, // what this wait is proving
    builds = null, // a buildRecorder()
    nudge = null, // re-fires the edit (needs `builds`)
    nudgeMs = 2000, // gap between re-fires
    pollMs = POLL_MS, // gap between reads
    load, // 1-minute load average, the real one when unset
    cpus, // CPU count, the real one when unset
    now = Date.now, // the clock and the waiter, so the timeout's OWN suite drives a virtual one
    sleep = setTimeout,
  } = options;

  const timeoutMs = rebuildTimeoutMs({ load, cpus });
  const startedAt = now();
  const startedBuilds = builds ? builds.state.started : 0;
  let lastNudgeAt = startedAt;
  let rendered = await read();

  while (!pattern.test(rendered) && now() - startedAt < timeoutMs) {
    await sleep(pollMs);
    if (nudge && builds && builds.state.started === startedBuilds && now() - lastNudgeAt >= nudgeMs) {
      nudge();
      lastNudgeAt = now();
    }
    rendered = await read();
  }

  if (pattern.test(rendered)) return;

  const factor = loadFactor({ load, cpus });
  const derivation = `timeout ${timeoutMs}ms = ${BASE_REBUILD_TIMEOUT_MS}ms floor × ${factor.toFixed(2)} load factor`;

  assert.match(
    rendered,
    pattern,
    `${message} — no rebuild carried it in ${now() - startedAt}ms (${derivation}); ${builds ? builds.describe() : 'no build events were recorded'}`,
  );
}

/**
 * The files a chokidar watcher does not list yet. A file is listed the moment
 * its own fs watcher is armed, so a listed file's next edit is seen.
 * @param {object} watcher - a chokidar FSWatcher
 * @param {string[]} files - absolute paths
 * @returns {string[]} the unlisted ones
 */
function unwatchedFiles(watcher, files) {
  const listed = new Set();
  for (const [dir, children] of Object.entries(watcher.getWatched())) {
    children.forEach((child) => listed.add(path.resolve(watcher.options.cwd || '', dir, child)));
  }

  return files.filter((file) => !listed.has(file));
}

/**
 * Poll a chokidar watcher until it lists every file, to the derived timeout.
 *
 * chokidar emits `ready` before its directory walk ends whenever a watch root
 * is missing (Eleventy always registers some), so an edit made the moment
 * `watch()` resolves can predate its file's watcher and is never reported.
 * @param {object} options
 * @param {object} options.watcher - a chokidar FSWatcher (Eleventy's `elev.watcher`)
 * @param {string[]} options.files - absolute paths the suite will edit
 * @returns {Promise<void>}
 */
async function waitForWatched(options) {
  const { watcher, files } = options;
  const timeoutMs = rebuildTimeoutMs();
  const startedAt = Date.now();
  let pending = unwatchedFiles(watcher, files);

  while (pending.length && Date.now() - startedAt < timeoutMs) {
    await setTimeout(POLL_MS);
    pending = unwatchedFiles(watcher, files);
  }

  assert.deepEqual(pending, [], `the watcher never armed these files in ${Date.now() - startedAt}ms (timeout ${timeoutMs}ms)`);
}

/**
 * Wait until the platform has reported every file written so far. macOS hands
 * out file events late on a busy machine, so a watcher armed right after a
 * suite's setup hears the setup as edits. The events come in one global order:
 * once a marker written AFTER the setup is reported, a watcher armed next hears
 * none of it. The marker is rewritten, because a fresh stream can miss one.
 * @returns {Promise<void>}
 */
async function waitForFileEvents() {
  const dir = mkTmp('omega-file-events-');
  const timeoutMs = rebuildTimeoutMs();
  const startedAt = Date.now();
  let reported = false;
  const watcher = fs.watch(dir, { recursive: true }, (event, file) => { reported ||= file === 'marker'; });

  while (!reported && Date.now() - startedAt < timeoutMs) {
    fs.writeFileSync(path.join(dir, 'marker'), String(Date.now()));
    await setTimeout(POLL_MS);
  }
  watcher.close();

  assert.ok(reported, `no file event was reported in ${Date.now() - startedAt}ms (timeout ${timeoutMs}ms)`);
}

/**
 * Wait until a watch loop has been quiet for a stretch: the page poll returns on
 * its marker while the other pages are still being written, and one more
 * rebuild may be queued behind it.
 * @param {object} options
 * @param {object} options.elev - the watching Eleventy instance
 * @param {object} options.builds - its buildRecorder()
 * @returns {Promise<void>}
 */
async function waitForQuiet(options) {
  const { elev, builds } = options;
  let seen = builds.state.started;

  for (let quiet = 0; quiet < QUIET_POLLS;) {
    await setTimeout(POLL_MS);
    quiet = elev.watchManager.isBuildRunning() || builds.state.started !== seen ? 0 : quiet + 1;
    seen = builds.state.started;
  }
}

module.exports = {
  BASE_REBUILD_TIMEOUT_MS,
  MAX_LOAD_FACTOR,
  POLL_MS,
  loadFactor,
  rebuildTimeoutMs,
  caseTimeoutMs,
  buildRecorder,
  waitForRebuild,
  waitForWatched,
  waitForFileEvents,
  waitForQuiet,
};
