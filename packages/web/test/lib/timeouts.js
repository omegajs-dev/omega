/**
 * What the rebuild-watching suites in commands/dev/watch/ share: their timeout, their
 * wait for a rebuild, and the one Eleventy watch most of them run. Each edit is saved
 * once: the watch sees every save. The timeout that makes a solo run fail FAST is the
 * one that flakes under load, so it is DERIVED from this machine's CONTENTION right
 * now, the 1-minute load average per CPU: a run beside other work waits proportionally
 * longer for its build. The floor is the solo timeout and the load factor is capped,
 * so a real hang still fails in bounded time.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout } = require('node:timers/promises');
const { watchInBatches } = require('../../dist/commands/lib/watch-batches.js');

// The solo floor. No derived timeout is ever shorter than this.
const BASE_REBUILD_TIMEOUT_MS = 30000;

// The ceiling on the contention multiplier. A wedged machine must still reach
// a verdict: 6 × 30s is the longest a hang may hide behind "it was busy".
const MAX_LOAD_FACTOR = 6;

// The gap between polls of the built artifact.
const POLL_MS = 50;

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
 * Run one case's Eleventy watch, started the way `omega dev` starts it, and hand back its
 * edits, each judged by the build that held it. It stops when the case ends, between builds.
 * @param {object} t - the case's context
 * @param {object} options
 * @param {string} options.src - the input folder
 * @param {string} options.out - the output folder
 * @param {function} options.config - the suite's own `config:` callback
 * @param {function} options.cleanup - the suite's own teardown, once the watch is still
 * @returns {Promise<{ elev: object, page: function, edit: function }>}
 */
async function watchEleventy(t, options) {
  const { src, out, config, cleanup } = options;
  const Eleventy = require('@11ty/eleventy').default;
  // Each batch of changed files Eleventy took since the last edit began: the config runs it
  // caused, and whether Eleventy is through with it, the reload of its server included
  const batches = [];
  let running = null;
  let edits = 0;

  const elev = new Eleventy(src, out, {
    quietMode: true,
    configPath: false,
    config: (eleventyConfig) => {
      if (running) running.configRuns += 1;
      eleventyConfig.on('eleventy.beforeWatch', (queue) => {
        running = { files: queue.map((file) => path.resolve(file)), configRuns: 0, ended: false };
        batches.push(running);
      });
      eleventyConfig.on('eleventy.afterwatch', () => {
        running.ended = true;
        running = null;
      });
      return config(eleventyConfig);
    },
  });

  const builds = recordBuilds(elev);
  const page = (file = 'index.html') => fs.readFileSync(path.join(out, file), 'utf8');

  /**
   * Save an edit once: the build that held it has put it on the page, and no build held a
   * file the edit did not write.
   * @param {object} edited
   * @param {function} edited.save - (mark) => the files it wrote, the one that carries the edit first
   * @param {function} edited.shows - (mark) => what the page must then match
   * @param {string} edited.message - what this edit is proving
   * @param {string} [edited.file] - the built page
   * @returns {Promise<{ mark: string, batches: object[] }>} the edit's mark, and the batches that held it
   */
  async function edit({ save, shows, message, file }) {
    batches.length = 0;
    edits += 1;
    const mark = `EDIT-${edits}`;
    const own = save(mark);

    await t.waitFor(() => assert.ok(
      batches.some((batch) => batch.ended && batch.files.includes(own[0])),
      `${message}: no build has held the save; ${builds.describe()}`,
    ), { timeout: rebuildTimeoutMs() });
    assert.match(page(file), shows(mark), `${message}; ${builds.describe()}`);
    assert.deepStrictEqual(batches.flatMap((batch) => batch.files).filter((name) => !own.includes(name)), [], `${message}: only what was saved is built`);

    return { mark, batches: batches.slice() };
  }

  await elev.init();
  await watchInBatches(elev);
  t.after(async () => {
    try {
      await elev.stopWatch();
      // The watch stops at once, and a build that runs still reads and writes
      await t.waitFor(() => assert.strictEqual(running, null, builds.describe()), { timeout: rebuildTimeoutMs() });
    } finally {
      cleanup();
    }
  });

  return { elev, page, edit };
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
  watchEleventy,
};
