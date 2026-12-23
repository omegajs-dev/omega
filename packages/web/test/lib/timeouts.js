/**
 * What the rebuild-watching suites in commands/dev/watch/ share: their timeout, their
 * waits, and the one Eleventy watch most of them run. The timeout that makes a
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
const { watchInBatches } = require('../../dist/commands/lib/watch-batches.js');

// The solo floor. No derived timeout is ever shorter than this.
const BASE_REBUILD_TIMEOUT_MS = 30000;

// The ceiling on the contention multiplier. A wedged machine must still reach
// a verdict: 6 × 30s is the longest a hang may hide behind "it was busy".
const MAX_LOAD_FACTOR = 6;

// The gap between polls of the built artifact.
const POLL_MS = 50;

// The gap between two saves of an edit the watch has not heard.
const RESAVE_MS = 2000;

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
  // `overlaps` counts the builds that started before the one ahead of them had ended,
  // `failed` the finished ones that ended in an error
  const state = { started: 0, finished: 0, failed: 0, overlaps: 0, lastEventAt: null, lastEvent: null };

  const note = (event) => {
    state.lastEvent = event;
    state.lastEventAt = Date.now();
  };

  return {
    state,
    onStart() {
      if (state.started > state.finished) state.overlaps += 1;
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
 * Record every build of an Eleventy instance, counted around its own `write`: a
 * build that fails emits no `eleventy.after`.
 * @param {object} elev - the Eleventy instance, before its watch starts
 * @returns {object} its buildRecorder()
 */
function recordBuilds(elev) {
  const builds = buildRecorder();
  const write = elev.write.bind(elev);
  elev.write = async () => {
    builds.onStart();
    try {
      return await write();
    } catch (error) {
      builds.state.failed += 1;
      throw error;
    } finally {
      builds.onFinish();
    }
  };

  return builds;
}

/**
 * Poll `read()` until it matches `pattern`, to the derived timeout, whose
 * message says whether the machine was loaded or the watcher stopped rebuilding.
 * @param {object} options - each named at its line below
 * @returns {Promise<void>}
 */
async function waitForRebuild(options) {
  const {
    read, // reads the built artifact (a string, or a promise of one)
    pattern, // what the rebuild must produce
    message, // what this wait is proving
    builds = null, // a buildRecorder()
    pollMs = POLL_MS, // gap between reads
    load, // 1-minute load average, the real one when unset
    cpus, // CPU count, the real one when unset
    now = Date.now, // the clock and the waiter, so the timeout's OWN suite drives a virtual one
    sleep = setTimeout,
  } = options;

  const timeoutMs = rebuildTimeoutMs({ load, cpus });
  const startedAt = now();
  let rendered = await read();

  while (!pattern.test(rendered) && now() - startedAt < timeoutMs) {
    await sleep(pollMs);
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
 * Save files, and again while the watch has not heard them: macOS never replays a save that
 * predates a fresh folder's stream, and drops some for good on a busy machine. A save that
 * was heard is never made again, so one that is then served stale still fails.
 * @param {object} options - each named at its line below
 * @returns {Promise<void>}
 */
async function saveUntilHeard(options) {
  const {
    save, // writes the files, every time the same
    heard, // whether the watch has reported them
    message, // what this save is proving
    resave = true, // false saves once: that the first save is heard is the point
    pollMs = POLL_MS, // gap between looks
    now = Date.now, // the clock and the waiter, so this loop's OWN suite drives a virtual one
    sleep = setTimeout,
  } = options;

  const timeoutMs = rebuildTimeoutMs();
  // A busy machine reports late more often than never, so its saves are further apart too
  const resaveMs = RESAVE_MS * loadFactor();
  const startedAt = now();
  await save();
  let savedAt = now();

  while (!heard() && now() - startedAt < timeoutMs) {
    await sleep(pollMs);
    if (!resave || heard() || now() - savedAt < resaveMs) continue;
    await save();
    savedAt = now();
  }

  assert.ok(heard(), `${message}: the watch heard no save in ${now() - startedAt}ms (timeout ${timeoutMs}ms)`);
}

/**
 * Wait until a watch has been quiet for a stretch: nothing new from it, and no build running.
 * @param {object} options - each named at its line below
 * @returns {Promise<void>}
 */
async function waitForQuiet(options) {
  const {
    events, // a number that moves with each thing the watch does
    describe, // the line a timeout adds, such as a buildRecorder()'s
    idle = () => true, // whether no build is running, where the caller can tell
    polls = QUIET_POLLS, // how many quiet polls in a row make the stretch
  } = options;

  const timeoutMs = rebuildTimeoutMs();
  const startedAt = Date.now();
  let still = 0;
  for (let seen = events(); still < polls && Date.now() - startedAt < timeoutMs; seen = events()) {
    await setTimeout(POLL_MS);
    still = idle() && events() === seen ? still + 1 : 0;
  }

  assert.ok(still >= polls, `the watch never went quiet in ${Date.now() - startedAt}ms (timeout ${timeoutMs}ms); ${describe()}`);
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
 * Wait until the platform reports a marker written after a suite's setup. macOS
 * hands out file events late on a busy machine, so a watcher armed right after
 * the setup hears the setup as edits. This makes that rarer and no more: a file
 * written before the marker can still be reported after it, seconds late, so a
 * case judges what it heard. The marker is rewritten, as a fresh stream can miss one.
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
 * Run one case's Eleventy watch, started the way `omega dev` starts it, and hand back its
 * edits, judged by what the watcher heard. It stops when the case ends, between builds.
 * @param {object} t - the case's context
 * @param {object} options
 * @param {string} options.src - the input folder
 * @param {string} options.out - the output folder
 * @param {function} options.config - the suite's own `config:` callback
 * @param {string[]} options.files - the files the watcher must list before the first edit
 * @param {function} options.cleanup - the suite's own teardown, once the watch is still
 * @returns {Promise<{ elev: object, page: function, edit: function, quiet: function }>}
 */
async function watchEleventy(t, options) {
  const { src, out, config, files, cleanup } = options;
  const Eleventy = require('@11ty/eleventy').default;
  // Each batch of changed files the watcher took since the last edit began, with the config runs it caused
  const batches = [];
  let taken = 0;
  let edits = 0;

  const elev = new Eleventy(src, out, {
    quietMode: true,
    configPath: false,
    config: (eleventyConfig) => {
      // A config reset runs this before another batch can start, so the run is the newest batch's
      if (batches.length) batches.at(-1).configRuns += 1;
      eleventyConfig.on('eleventy.beforeWatch', (queue) => {
        taken += 1;
        batches.push({ files: queue.map((file) => path.resolve(file)), configRuns: 0 });
      });
      return config(eleventyConfig);
    },
  });

  const builds = recordBuilds(elev);

  // The first build and one per batch have ended. The manager alone is no answer: a
  // config reset replaces it in the middle of the build it serves.
  const idle = () => builds.state.finished === 1 + taken && !elev.watchManager.isBuildRunning();

  const idleFor = (polls) => waitForQuiet({ events: () => taken, describe: builds.describe, idle, polls });
  const quiet = () => idleFor(QUIET_POLLS);
  const page = (file = 'index.html') => fs.readFileSync(path.join(out, file), 'utf8');

  /**
   * Save an edit: once the watcher heard it, the page must carry it. The batches handed back
   * held it ALONE: a file reported late can share the rebuild and reset the config by its own
   * right, so an edit that was served is then made once more, under a new mark.
   * @param {object} edited
   * @param {function} edited.save - (mark) => the files it wrote, the one that carries the edit first
   * @param {function} edited.shows - (mark) => what the page must then match
   * @param {string} edited.message - what this edit is proving
   * @param {string} [edited.file] - the built page
   * @param {boolean} [edited.resave] - false for a case about the first save being heard
   * @returns {Promise<{ mark: string, batches: object[] }>} the mark that landed, and the batches that held it
   */
  async function edit({ save, shows, message, file, resave }) {
    const timeoutMs = rebuildTimeoutMs();
    const startedAt = Date.now();

    for (;;) {
      // From a quiet loop, every batch that follows started after the save and read what it wrote
      if (batches.length) await quiet();
      batches.length = 0;
      edits += 1;
      const mark = `EDIT-${edits}`;
      let own;
      await saveUntilHeard({
        save: () => { own = save(mark); },
        heard: () => batches.some((batch) => batch.files.includes(own[0])),
        message,
        resave,
      });
      await idleFor(1);
      assert.match(page(file), shows(mark), `${message}; ${builds.describe()}`);

      if (batches.every((batch) => batch.files.length && batch.files.every((name) => own.includes(name)))) return { mark, batches: batches.slice() };
      assert.ok(Date.now() - startedAt < timeoutMs, `${message}: no rebuild held the edit alone in ${Date.now() - startedAt}ms (timeout ${timeoutMs}ms): ${JSON.stringify(batches)}`);
    }
  }

  await waitForFileEvents();
  await elev.init();
  await watchInBatches(elev);
  t.after(async () => {
    try {
      await quiet();
    } finally {
      await elev.stopWatch();
    }
    // An event already in hand when the watcher closed still starts its build
    await quiet();
    cleanup();
  });
  await waitForWatched({ watcher: elev.watcher, files });

  return { elev, page, edit, quiet };
}

module.exports = {
  BASE_REBUILD_TIMEOUT_MS,
  MAX_LOAD_FACTOR,
  loadFactor,
  rebuildTimeoutMs,
  caseTimeoutMs,
  buildRecorder,
  recordBuilds,
  waitForRebuild,
  saveUntilHeard,
  waitForQuiet,
  waitForFileEvents,
  watchEleventy,
};
