/**
 * A real `omega dev` for one case: the verb in a process of its own over a temp web
 * target, on a free port. It ends with the case.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { start, verbEnv, freePort, SPAWN_TIMEOUT, VERB_TIMEOUT } = require('@omega.js/web/test');
const { webTarget, CLI_RUN } = require('./web-target.js');

/**
 * Start the run and wait until its page answers and its ports file is written, the
 * boot's last step, after both watchers have started.
 * @param {object} t - The case's context.
 * @param {object} files - The target's own `{ relativePath: content }` files (webTarget's `extra`).
 * @param {{timeout?: number, brand?: object}} [options] - How long the process may live, VERB_TIMEOUT by default;
 *   `brand` puts the target inside a brand, as webTarget takes it.
 * @returns {Promise<{dir: string, port: number, url: string, portsFile: string, dev: object}>} `dev` is the
 *   running process, as `start` answers it.
 */
async function startDevRun(t, files, { timeout = VERB_TIMEOUT, brand } = {}) {
  const dir = webTarget(files, 'omega-dev-run-', { brand });
  const port = await freePort();
  const url = `http://localhost:${port}`;
  const portsFile = path.join(dir, '.temp', 'ports.json');

  const dev = start(process.execPath, [CLI_RUN, 'dev', '--no-https', `--port=${port}`], { cwd: dir, env: verbEnv({ OMEGA_SKIP_FRESHNESS: '1' }), detached: true, timeout });
  t.after(() => dev.end('SIGKILL'));
  await t.waitFor(async () => {
    const page = await fetch(`${url}/`).catch(() => null);
    assert.strictEqual(page?.status, 200, dev.output());
  }, { timeout: SPAWN_TIMEOUT, interval: 200 });
  await t.waitFor(() => assert.ok(fs.existsSync(portsFile), dev.output()), { timeout: SPAWN_TIMEOUT });

  return { dir, port, url, portsFile, dev };
}

module.exports = { startDevRun };
