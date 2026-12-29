/**
 * A real `omega dev` for one case: the verb in a process of its own over a temp web
 * target, on a free port, and a page open on it. Both end with the case.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { start, verbEnv, freePorts, SPAWN_TIMEOUT, VERB_TIMEOUT } = require('@omega.js/web/test');
const { webTarget, CLI_RUN } = require('./web-target.js');

/**
 * Start the run and wait until its page answers and its ports file is written, the
 * boot's last step, after both watchers have started.
 * @param {object} t - The case's context.
 * @param {object} files - The target's own `{ relativePath: content }` files (webTarget's `extra`).
 * @param {{timeout?: number, brand?: object, silent?: boolean, dir?: string}} [options] - How long the process may live,
 *   VERB_TIMEOUT by default; `brand` puts the target inside a brand, as webTarget takes it; `silent` runs it on a system that
 *   tells its watches nothing by itself (devkit's `silent-watch-preload.js`); `dir` is an earlier run's target, in place of a fresh one.
 * @returns {Promise<{dir: string, port: number, url: string, portsFile: string, dev: object, tell: function(string): void}>}
 *   `dev` is the running process, as `start` answers it; `tell(file)` has a silent system tell the run of a file now.
 */
async function startDevRun(t, files, { timeout = VERB_TIMEOUT, brand, silent = false, dir = webTarget(files, 'omega-dev-run-', { brand }) } = {}) {
  const { website: port } = await freePorts(['website']);
  const url = `http://localhost:${port}`;
  const portsFile = path.join(dir, '.temp', 'ports-test.json');
  const preload = silent ? ['-r', require.resolve('../../dist/vendor/devkit/test/silent-watch-preload.js')] : [];

  const dev = start(process.execPath, [...preload, CLI_RUN, 'dev', '--no-https', `--port=${port}`], {
    cwd: dir, env: verbEnv({ OMEGA_SKIP_FRESHNESS: '1' }), detached: true, timeout, ...(silent && { stdin: 'open' }),
  });
  t.after(() => dev.end('SIGKILL'));
  await t.waitFor(async () => {
    const page = await fetch(`${url}/`).catch(() => null);
    assert.strictEqual(page?.status, 200, dev.output());
  }, { timeout: SPAWN_TIMEOUT, interval: 200 });
  await t.waitFor(() => assert.ok(fs.existsSync(portsFile), dev.output()), { timeout: SPAWN_TIMEOUT });

  return { dir, port, url, portsFile, dev, tell: (file) => dev.child.stdin.write(`${file}\n`) };
}

/**
 * Open a page on a run: the line the dev server tells every open page on, as its live-reload script holds it.
 * @param {object} t - The case's context.
 * @param {string} url - The run's address.
 * @returns {Promise<string[]>} What the page is told from now on, filled as it comes: `css` to swap its styles in place, `reload` for all else.
 */
async function openPage(t, url) {
  const told = [];
  const { promise: connected, resolve, reject } = Promise.withResolvers();
  const page = new WebSocket(url.replace(/^http/, 'ws'));
  t.after(() => page.close());
  page.addEventListener('error', () => reject(new Error(`no page could open on ${url}`)));
  page.addEventListener('message', ({ data }) => {
    const { type, status, subtype } = JSON.parse(data);
    if (status === 'connected') resolve();
    if (type === 'eleventy.reload') told.push(subtype || 'reload');
  });
  await connected;
  return told;
}

module.exports = { startDevRun, openPage };
