/**
 * The mcp-router suites' shared pieces: the bundled layer read alone, the
 * overlay and the env a router under test reads, and the live children a run tagged.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { run, describeRun, ownEnv } = require('@omega.js/devkit/test');

const registry = require('../../src/lib/registry.js');

// The bundled layer alone, so a real user overlay cannot colour an expectation.
const BUNDLED_ONLY = { overlayDir: path.join(os.tmpdir(), 'mcp-router-no-such-overlay') };

/**
 * Write <entries> as the overlay at <overlayDir>, every bundled default turned
 * off first by the one-key overlay the layering promises.
 * @param {string} overlayDir - The overlay a router process reads
 * @param {Object<string, object>} [entries] - Upstream name to its config
 */
function writeOverlay(overlayDir, entries = {}) {
  const off = Object.fromEntries(Object.keys(registry.loadUpstreams(BUNDLED_ONLY)).map((name) => [name, { enabled: false }]));
  for (const [name, config] of Object.entries({ ...off, ...entries })) {
    fs.mkdirSync(path.join(overlayDir, name), { recursive: true });
    fs.writeFileSync(path.join(overlayDir, name, 'config.json'), `${JSON.stringify(config, null, 2)}\n`);
  }
}

/**
 * The env a router or CLI under test runs on: the overlay at <overlayDir>, and
 * the `.env` inside it, absent unless a suite writes one, so no run opens the
 * machine's real one.
 * @param {string} overlayDir - The overlay it reads
 * @param {Object<string, string|undefined>} [vars] - More vars, as `ownEnv` takes them
 * @returns {Object<string, string>}
 */
const routerEnv = (overlayDir, vars) => ownEnv({
  MCP_ROUTER_SERVERS_DIR: overlayDir,
  MCP_ROUTER_ENV_FILE: path.join(overlayDir, '.env'),
  ...vars,
});

/**
 * The pids whose command line holds <tag>, none when nothing matches. No shell:
 * `pgrep -f` would match a `sh -c` wrapper's own argv. It exits 0 on a match and
 * 1, printing nothing, on none; any other end is pgrep failing, which throws.
 * @param {string} tag - The extra argv a test's children carry
 * @returns {string[]}
 */
const liveChildren = (tag) => {
  const result = run('pgrep', ['-f', tag]);
  assert.ok(result.status === 0 || result.status === 1, `pgrep -f ${tag}: ${describeRun(result)}`);
  return result.stdout.split('\n').filter(Boolean);
};

module.exports = { BUNDLED_ONLY, writeOverlay, routerEnv, liveChildren };
