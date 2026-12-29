/**
 * `omega dev` and `omega build` write the SAME `dist/`, so a build run while
 * dev is serving that folder silently poisons the running session — the dev
 * server keeps serving production-stamped pages until someone restarts it.
 *
 * The build REFUSES while the target's dev run is live. The dev run is known by
 * the ports file it publishes (`.temp/ports.json`, a test's own
 * `.temp/ports-test.json`, pid-stamped, cleared on shutdown): the same file
 * every sibling tool already reads, so there is no second lock to keep in sync. A crash leaves that file behind with a dead pid:
 * that one is ignored, because a stale lock must never wedge a build.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/web/test');
const { webTarget, RETIRED_KEY_CONFIG } = require('../../lib/web-target.js');

const build = require('../../../dist/commands/build.js');

// A dead pid — the crash leftover a build has to see through. Above the
// platform's pid ceiling, so it can never belong to a live process.
const DEAD_PID = 4194305;

/**
 * A temp web target. Its config carries the retired `payment.processors` key,
 * a fatal finding, so a build that gets PAST the dev-lock guard fails fast on
 * the config instead of running a real 11ty build in a test.
 */
function consumer() {
  return webTarget({ 'config/omega.json5': RETIRED_KEY_CONFIG, 'src/index.md': '# home' }, 'omega-web-dev-lock-');
}

/** Publish a ports file the way the dev server does, owned by `pid`. */
function publishPorts(root, pid, name = 'ports.json') {
  fs.mkdirSync(path.join(root, '.temp'), { recursive: true });
  fs.writeFileSync(
    path.join(root, '.temp', name),
    JSON.stringify({ ports: { website: 4300 }, origin: 'https://localhost:4300', pid, startedAt: new Date().toISOString() }),
  );
}

describe('build-dev-lock', () => {
  for (const name of ['ports.json', 'ports-test.json']) {
    test(`a build refuses while this target's dev server is serving dist/, known by ${name}`, async (t) => {
      const root = consumer();
      publishPorts(root, process.pid, name); // live: this very process stands in for the dev run

      const previous = process.cwd();
      process.chdir(root);
      t.after(() => process.chdir(previous));

      await assert.rejects(build({ logFile: false }), { message: /omega dev is serving this target on :4300/ }, 'the refusal names the running dev server, in one line');

      assert.strictEqual(fs.existsSync(path.join(root, 'dist')), false, 'a refused build writes nothing into the served folder');
      assert.strictEqual(fs.existsSync(path.join(root, 'logs', 'build.log')), false, 'refusing costs the target nothing, not even a truncated log');
    });
  }

  test('a crash-stale ports file never wedges a build: the dead pid is ignored', async (t) => {
    const root = consumer();
    publishPorts(root, DEAD_PID); // the leftover of a dev server that crashed

    const previous = process.cwd();
    process.chdir(root);
    t.after(() => process.chdir(previous));

    // Past the guard, into the real work: this fixture's config is fatal, so the
    // build fails on THAT: the proof it never stopped at the stale lock.
    await assert.rejects(build({ logFile: false }), { message: /payment\.processors\.stripe is not a key the schema declares/ }, 'the build proceeded; the only thing that stopped it is the config');
  });
});
