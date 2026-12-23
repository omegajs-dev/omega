/**
 * A port of `omega dev` that another program takes between the pick and the
 * server: the real verb in a process of its own over a staged target. Its site
 * holds its first build, which starts once the assets are built, until the case
 * has taken the ports, so each is taken at that one moment.
 */
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const path = require('node:path');
const assert = require('node:assert/strict');
const {
  describe, test, needs, start, verbEnv, freePort, SPAWN_TIMEOUT, VERB_TIMEOUT, VERB_CASE_TIMEOUT,
} = require('@omega.js/web/test');
const { isPortFree } = require('../../../dist/vendor/config/index.js');
const { webTarget, CLI_RUN } = require('../../lib/web-target.js');

// Where the port behind the HTTPS server is picked from, and how many from there on a case takes.
const INNER_BASE = 4443;
const INNER_TAKEN = 3;

const PAGE = '---\nlayout: frontend/core/base\npermalink: /\n---\nthe site under test\n';

// A global data file: Eleventy waits for its answer in each build, and the files it passes on are at the target's root.
const GATE = `const fs = require('node:fs');
const path = require('node:path');
const at = (name) => path.join(__dirname, '..', '..', name);
module.exports = async () => {
  fs.writeFileSync(at('assets-built'), '');
  while (!fs.existsSync(at('ports-taken'))) await new Promise((resolve) => setTimeout(resolve, 20));
  return true;
};
`;

/** Hold `port` as another program would, to the case's end: on every address, or on `host` alone. */
async function take(t, port, host) {
  const stranger = http.createServer((req, res) => res.end('another program'));
  await new Promise((resolve, reject) => stranger.once('error', reject).listen({ port, host }, resolve));
  t.after(() => new Promise((resolve) => { stranger.close(resolve); stranger.closeAllConnections(); }));
}

/**
 * Run the verb on a port of its own, `takePorts` once its assets are built, and wait until it ended or says it serves:
 * a run that goes on past a lost port says so at once, and is not waited out.
 * @param {object} t - The case's context.
 * @param {string[]} flags - The verb's flags besides its port.
 * @param {function(number): Promise<void>} takePorts - Handed the run's public port.
 * @returns {Promise<{port: number, output: string, end: {status: number|null, serves: boolean, published: boolean}}>} `status` is null while it runs.
 */
async function devPast(t, flags, takePorts) {
  const dir = webTarget({ 'src/pages/index.md': PAGE, 'src/_data/gate.cjs': GATE }, 'omega-dev-lost-port-');
  const at = (name) => path.join(dir, name);
  const port = await freePort();
  const dev = start(process.execPath, [CLI_RUN, 'dev', `--port=${port}`, ...flags], { cwd: dir, env: verbEnv({ OMEGA_SKIP_FRESHNESS: '1' }), detached: true, timeout: VERB_TIMEOUT });
  t.after(() => dev.end('SIGKILL'));

  await t.waitFor(() => assert.ok(fs.existsSync(at('assets-built')), dev.output()), { timeout: SPAWN_TIMEOUT, interval: 20 });
  await takePorts(port);
  fs.writeFileSync(at('ports-taken'), '');

  const ended = () => dev.child.exitCode !== null;
  const serves = () => /Dev server:/.test(dev.output());
  await t.waitFor(() => assert.ok(ended() || serves(), dev.output()), { timeout: SPAWN_TIMEOUT, interval: 50 });
  // Its output is whole only once its streams have closed
  if (ended()) await dev.done;

  return { port, output: dev.output(), end: { status: dev.child.exitCode, serves: serves(), published: fs.existsSync(at('.temp/ports.json')) } };
}

/** The body the public HTTPS address answers `/` with. */
function publicPage(port) {
  return new Promise((resolve, reject) => {
    https.get(`https://localhost:${port}/`, { rejectUnauthorized: false, headers: { connection: 'close' } }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve(body));
    }).on('error', reject);
  });
}

describe('omega dev on a port another program takes while it builds', () => {
  const LOST = { status: 1, serves: false, published: false };

  // On macOS Eleventy's own bind succeeds beside a listener on 127.0.0.1 alone, so that holder is a case of its own.
  for (const [holder, host] of [['every address', undefined], ['127.0.0.1 alone', '127.0.0.1']]) {
    test(`ends with 1 naming its plain port, held on ${holder}, and publishes none`, { timeout: VERB_CASE_TIMEOUT }, async (t) => {
      const { port, output, end } = await devPast(t, ['--no-https'], (own) => take(t, own, host));

      assert.deepStrictEqual(end, LOST, output);
      assert.match(output, new RegExp(`Port ${port} \\(website\\) was taken while the server started`));
    });
  }

  test('ends with 1 naming its HTTPS port, and publishes none', { timeout: VERB_CASE_TIMEOUT, skip: needs('mkcert') }, async (t) => {
    const { port, output, end } = await devPast(t, [], (own) => take(t, own));

    assert.deepStrictEqual(end, LOST, output);
    assert.match(output, new RegExp(`Port ${port} \\(https\\) was taken while the server started`));
  });

  test('serves the site on its HTTPS port, whatever takes the ports behind it', { timeout: VERB_CASE_TIMEOUT, skip: needs('mkcert') }, async (t) => {
    const { port, output, end } = await devPast(t, [], async () => {
      for (let inner = INNER_BASE, taken = 0; taken < INNER_TAKEN; inner += 1) {
        // One held already is another server's own, which the pick steps past as this does
        if (!await isPortFree(inner)) continue;
        await take(t, inner);
        taken += 1;
      }
    });

    assert.deepStrictEqual(end, { status: null, serves: true, published: true }, output);
    assert.match(await publicPage(port), /the site under test/);
  });
});
