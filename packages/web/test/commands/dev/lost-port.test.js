/**
 * The port of `omega dev` between the pick and the server: another program takes
 * it, or a second website looks for one. The real verb runs in a process of its
 * own over a staged target. Its site holds its first build, which starts once
 * the assets are built, until the case lets it go on.
 */
const { randomInt } = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const path = require('node:path');
const assert = require('node:assert/strict');
const {
  describe, test, needs, start, verbEnv, freePort, SPAWN_TIMEOUT, VERB_TIMEOUT, VERB_CASE_TIMEOUT,
} = require('@omega.js/web/test');
const { isPortFree, resolvePorts } = require('../../../dist/vendor/config/index.js');
const { webTarget, CLI_RUN } = require('../../lib/web-target.js');

// Where the port behind the HTTPS server is picked from, and how many from there on a case takes.
const INNER_BASE = 4443;
const INNER_TAKEN = 3;

// How a run stands once it ended or serves.
const LOST = { status: 1, serves: false, published: false };
const UP = { status: null, serves: true, published: true };

// A global data file: Eleventy waits for its answer in each build, and the files it passes on are at the target's root.
const GATE = `const fs = require('node:fs');
const path = require('node:path');
const at = (name) => path.join(__dirname, '..', '..', name);
module.exports = async () => {
  fs.writeFileSync(at('assets-built'), '');
  while (!fs.existsSync(at('go-on'))) await new Promise((resolve) => setTimeout(resolve, 20));
  return true;
};
`;

/** A website's own files: one page that says `text`, and the gate that holds its first build. */
function heldSite(text) {
  return { 'src/pages/index.md': `---\nlayout: frontend/core/base\npermalink: /\n---\n${text}\n`, 'src/_data/gate.cjs': GATE };
}

const TWO_WEBSITES = `{
  brand: { id: 'fixture', name: 'Fixture', url: 'https://fixture.example.com', description: 'A fixture brand.' },
  targets: { web: { type: 'web' }, admin: { type: 'web' } },
}`;

/** A brand with two websites, both held: the folder of `web`, its first, and of `admin`, its second. */
function twoWebsites() {
  const admin = {
    'package.json': JSON.stringify({ name: 'fixture-admin', private: true, dependencies: { '@omega.js/web': '*' } }),
    ...heldSite('the second website'),
  };
  const web = webTarget(heldSite('the first website'), 'omega-dev-two-websites-', {
    brand: {
      'config/omega.json5': TWO_WEBSITES,
      ...Object.fromEntries(Object.entries(admin).map(([relative, content]) => [`targets/admin/${relative}`, content])),
    },
  });
  return { web, admin: path.join(path.dirname(web), 'admin') };
}

/** Hold `port` as another program would, to the case's end: on every address, or on `host` alone. */
async function take(t, port, host) {
  const stranger = http.createServer((req, res) => res.end('another program'));
  await new Promise((resolve, reject) => stranger.once('error', reject).listen({ port, host }, resolve));
  t.after(() => new Promise((resolve) => { stranger.close(resolve); stranger.closeAllConnections(); }));
}

/**
 * Start the verb over a held site, and wait until its first build has begun, its port picked and nothing served yet, or it ended before.
 * @param {object} t - The case's context; the run ends with it.
 * @param {string} dir - The website's folder.
 * @param {string[]} flags - The verb's flags.
 * @param {object} [env] - Variables over the verb's own.
 * @returns {Promise<{builds: boolean, output: function(): string, goOn: function(): Promise<object>}>} `builds` is false for a run
 *   that ended first. `goOn` lets the build go on and waits until the run ended or says it serves: one that goes on past a lost
 *   port says so at once. It answers `{ output, end: { status, serves, published } }`, `status` null while the run lives.
 */
async function heldDev(t, dir, flags, env = {}) {
  const at = (name) => path.join(dir, name);
  const dev = start(process.execPath, [CLI_RUN, 'dev', ...flags], { cwd: dir, env: verbEnv({ OMEGA_SKIP_FRESHNESS: '1', ...env }), detached: true, timeout: VERB_TIMEOUT });
  t.after(() => dev.end('SIGKILL'));
  const builds = () => fs.existsSync(at('assets-built'));
  const ended = () => dev.child.exitCode !== null;
  const serves = () => /Dev server:/.test(dev.output());

  await t.waitFor(() => assert.ok(builds() || ended(), dev.output()), { timeout: SPAWN_TIMEOUT, interval: 20 });

  const goOn = async () => {
    fs.writeFileSync(at('go-on'), '');
    await t.waitFor(() => assert.ok(ended() || serves(), dev.output()), { timeout: SPAWN_TIMEOUT, interval: 50 });
    // Its output is whole only once its streams have closed
    if (ended()) await dev.done;
    return { output: dev.output(), end: { status: dev.child.exitCode, serves: serves(), published: fs.existsSync(at('.temp/ports.json')) } };
  };
  return { builds: builds(), output: dev.output, goOn };
}

/**
 * Run the verb on a port of its own, `takePorts` once its assets are built, to where it ended or says it serves.
 * @param {object} t - The case's context.
 * @param {string[]} flags - The verb's flags besides its port.
 * @param {function(number): Promise<void>} takePorts - Handed the run's public port.
 * @returns {Promise<{port: number, output: string, end: object}>} `output` and `end` as `heldDev`'s `goOn` answers them.
 */
async function devPast(t, flags, takePorts) {
  const port = await freePort();
  const run = await heldDev(t, webTarget(heldSite('the site under test'), 'omega-dev-lost-port-'), [`--port=${port}`, ...flags]);
  await takePorts(port);
  return { port, ...await run.goOn() };
}

/** The body a dev server's address (`http://localhost:<port>`, or its `https` twin) answers `/` with. */
function pageAt(address) {
  const { get } = address.startsWith('https:') ? https : http;
  return new Promise((resolve, reject) => {
    get(`${address}/`, { rejectUnauthorized: false, headers: { connection: 'close' } }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve(body));
    }).on('error', reject);
  });
}

describe('omega dev on a port another program takes while it builds', () => {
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

    assert.deepStrictEqual(end, UP, output);
    assert.match(await pageAt(`https://localhost:${port}`), /the site under test/);
  });
});

describe('omega dev of two websites, both started before either serves', () => {
  const PLAIN = ['--no-https'];

  for (const [lane, flags, skip] of [['plain http', PLAIN, false], ['HTTPS', [], needs('mkcert')]]) {
    test(`gives each a port of its own over ${lane} while the first one's is taken, and both serve their site`, { timeout: VERB_CASE_TIMEOUT, skip }, async (t) => {
      // From below the ports a system hands out by itself, where any outbound socket may hold the next ones.
      const { ports: { website: taken } } = await resolvePorts({ wanted: { website: randomInt(20000, 32000) } });
      await take(t, taken);
      const { web, admin } = twoWebsites();
      const env = { OMEGA_WEBSITE_PORT: String(taken) };

      const first = await heldDev(t, web, flags, env);
      const second = await heldDev(t, admin, flags, env);
      // One after the other, so the later one meets a server that listens already.
      const runs = [await first.goOn(), await second.goOn()];

      assert.deepStrictEqual(runs.map(({ end }) => end), [UP, UP], runs.map(({ output }) => output).join('\n'));
      const addresses = runs.map(({ output }) => output.match(/Dev server: (https?:\/\/localhost:\d+)/)[1]);
      assert.notStrictEqual(addresses[0], addresses[1]);
      assert.match(await pageAt(addresses[0]), /the first website/);
      assert.match(await pageAt(addresses[1]), /the second website/);
    });
  }

  test('refuses the second one pinned to the first one\'s port, before it builds', { timeout: VERB_CASE_TIMEOUT }, async (t) => {
    const port = await freePort();
    const { web, admin } = twoWebsites();
    const pinned = [...PLAIN, `--port=${port}`];

    await heldDev(t, web, pinned);
    const second = await heldDev(t, admin, pinned);
    assert.strictEqual(second.builds, false, second.output());
    const { output, end } = await second.goOn();

    assert.deepStrictEqual(end, LOST, output);
    assert.match(output, new RegExp(`Port ${port} \\(pinned via --port\\) is already in use`));
  });

  test('names the port the second one wanted when that one is taken', { timeout: VERB_CASE_TIMEOUT }, async (t) => {
    const wanted = await freePort();
    await take(t, wanted);

    const run = await heldDev(t, twoWebsites().admin, PLAIN, { OMEGA_WEBSITE_PORT: String(wanted - 1) });
    // The line comes with the server's address, once the first build is done
    const { output } = await run.goOn();

    assert.strictEqual(output.match(/Port (\d+) was taken/)?.[1], String(wanted), output);
  });
});
