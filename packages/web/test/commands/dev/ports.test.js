/**
 * Web-side port resolution: `omega dev`'s website-port allocator (pin via
 * --port or config ports.website, bump when taken, env-derived wanted) and
 * the sibling ports-file reader that composes the injected dev.ports map.
 * Real execution: real sockets hold ports, real temp-dir brands with real
 * ports files. A case that opens a port has one of its own. One case is about
 * the target's own folder: a run over an earlier one's `dist/` does not write it.
 */
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const assert = require('node:assert/strict');
const {
  describe, test, mkTmp, ownEnv, applyEnv, start, freePorts, SPAWN_TIMEOUT, VERB_CASE_TIMEOUT,
} = require('@omega.js/web/test');

const { resolveWebsitePort, websiteWantedPort, devPortsOption, devWebsiteOrigin } = require('../../../dist/commands/dev.js');
const { writePortsFile, readPortsFile } = require('../../../dist/vendor/config/index.js');
const { EleventyDevServer, wrapResponse, DEV_SERVER_SKIP } = require('../../lib/_dev-server.js');
const { buildWith, readBuildJson, runBuildJs, miniData } = require('../../lib/build.js');
const { startDevRun } = require('../../lib/dev-run.js');

// The ports files here are the ones of an `omega dev` a person started, and so is this process.
applyEnv(['OMEGA_TEST_PORTS']);

// A parent of a dev server: it picks a website's port from the number it was given, prints it, and keeps it until it is ended.
const PARENT = `require(process.argv[1]).resolvePorts({ wanted: { website: Number(process.argv[2]) } }).then(({ ports }) => {
  console.log(ports.website);
  setInterval(() => {}, 60000);
});`;

function occupy(port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.listen({ port, host: '127.0.0.1' }, () => resolve(server));
  });
}

// ---- devPortsOption (the live dev chrome the engine bakes per render)

/**
 * A brand with a website target and a backend publishing `ports` — no `ports`
 * means the backend has not published yet (the boot-order case).
 */
function bumpedBrand(ports) {
  const brand = mkTmp('dev-ports-brand-');
  fs.mkdirSync(path.join(brand, 'config'), { recursive: true });
  fs.writeFileSync(path.join(brand, 'config', 'omega.json5'), '{}');
  const backend = path.join(brand, 'targets', 'backend');
  const website = path.join(brand, 'targets', 'web');
  fs.mkdirSync(path.join(backend, '.temp'), { recursive: true });
  fs.mkdirSync(path.join(website, '.temp'), { recursive: true });
  const publish = (map) => fs.writeFileSync(path.join(backend, '.temp', 'ports.json'), JSON.stringify({
    ports: map, pid: process.pid, startedAt: 'x',
  }));
  if (ports) publish(ports);
  return { brand, backend, website, publish };
}

/** The dev chrome a BUILD wrote, read back out of its /build.js. */
function buildChrome(pages) {
  return readBuildJson(pages).config.dev;
}

/** The dev chrome a SERVED build.js carries, read the way a browser runs it. */
function servedChrome(source) {
  return runBuildJs(source).config.dev;
}

/**
 * GET a path off a dev server the way a BROWSER asks for it. Raw http, not
 * fetch: the request announces itself as a navigation (sec-fetch-mode), which
 * is what eleventy's live-reload injection keys on — and fetch strips that
 * header, so a page requested with it is served the client-request way no
 * browser ever sees.
 */
function navigate(port, urlPath) {
  return new Promise((resolve, reject) => {
    const request = http.get({
      host: '127.0.0.1',
      port,
      path: urlPath,
      headers: { 'sec-fetch-mode': 'navigate' },
    }, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => { body += chunk; });
      response.on('end', () => resolve(body));
    });
    request.on('error', reject);
  });
}

/** A dev server over `outDir`, wired exactly as the dev loop wires it. */
function devServer(name, outDir, port, dev) {
  const { devServerOptions } = require('../../../dist/commands/dev.js');
  const server = new EleventyDevServer(name, outDir, {
    ...devServerOptions(outDir, () => dev().ports.auth, dev),
    logger: { info: () => {}, log: () => {}, error: () => {} },
  });
  server.serve(port);
  return server;
}

describe('dev-ports', () => {
  // ---- resolveWebsitePort

  test('free wanted port resolves unbumped (env-derived wanted)', async () => {
    const { wanted } = await freePorts(['wanted']);
    const env = ownEnv({ OMEGA_WEBSITE_PORT: String(wanted) });
    const { port, bumped } = await resolveWebsitePort(mkTmp('dev-ports-bare-'), null, { env });
    assert.strictEqual(port, wanted);
    assert.strictEqual(bumped, false);
  });

  test('taken wanted port bumps to a later one', async () => {
    const { wanted } = await freePorts(['wanted']);
    const env = ownEnv({ OMEGA_WEBSITE_PORT: String(wanted) });
    const squatter = await occupy(wanted);
    try {
      const { port, bumped } = await resolveWebsitePort(mkTmp('dev-ports-bare-'), null, { env });
      assert.ok(port > wanted, `${port} should be past the held ${wanted}`);
      assert.strictEqual(bumped, true);
    } finally {
      squatter.close();
    }
  });

  test('a port its parent keeps for it is used unbumped, by the --port of that number too', async (t) => {
    const { wanted } = await freePorts(['wanted']);
    const parent = start(process.execPath, ['-e', PARENT, require.resolve('../../../dist/vendor/config/index.js'), String(wanted)]);
    t.after(() => parent.end('SIGKILL'));
    await t.waitFor(() => assert.match(parent.stdout(), /^\d+\n/, parent.output()), { timeout: SPAWN_TIMEOUT });
    const named = Number(parent.stdout());
    const env = ownEnv({ OMEGA_WEBSITE_PORT: String(named) });

    for (const flag of [null, named]) {
      const { port, bumped } = await resolveWebsitePort(mkTmp('dev-ports-bare-'), flag, { env });
      assert.deepStrictEqual({ port, bumped }, { port: named, bumped: false }, `--port ${flag}`);
    }
  });

  test('--port pins: free uses it verbatim, busy is a hard error', async () => {
    const bare = mkTmp('dev-ports-bare-');
    const { pin } = await freePorts(['pin']);
    const { port, bumped } = await resolveWebsitePort(bare, pin);
    assert.strictEqual(port, pin);
    assert.strictEqual(bumped, false);

    const squatter = await occupy(pin);
    try {
      await assert.rejects(resolveWebsitePort(bare, pin), { message: /pinned via --port/ });
    } finally {
      squatter.close();
    }
  });

  test('config ports.website pins', async () => {
    const root = mkTmp('dev-ports-pin-');
    const { pin } = await freePorts(['pin']);
    fs.mkdirSync(path.join(root, 'config'));
    fs.writeFileSync(path.join(root, 'config', 'omega.json5'), `{ ports: { website: ${pin} } }`);
    const { port, bumped } = await resolveWebsitePort(root, null);
    assert.strictEqual(port, pin);
    assert.strictEqual(bumped, false);
  });

  // ---- websiteWantedPort (per-target offsets: deterministic, no binding)

  test('websiteWantedPort: each web target wants base + its position among the web targets', () => {
    // A brand running two NAMED web targets: targets/web + targets/admin
    const brand = mkTmp('dev-ports-named-');
    fs.mkdirSync(path.join(brand, 'config'), { recursive: true });
    fs.writeFileSync(path.join(brand, 'config', 'omega.json5'), `{
    brand: { id: 'acme', name: 'Acme' },
    targets: {
      web: { type: 'web' },
      admin: { type: 'web', url: 'https://admin.acme.test' },
    },
  }`);
    const web = path.join(brand, 'targets', 'web');
    const admin = path.join(brand, 'targets', 'admin');
    fs.mkdirSync(web, { recursive: true });
    fs.mkdirSync(admin, { recursive: true });

    assert.strictEqual(websiteWantedPort(web), 4000, 'the first web target stays on the classic base');
    assert.strictEqual(websiteWantedPort(admin), 4001, 'admin offsets by its position among the web targets');

    // Env-derived base carries the offset too
    assert.strictEqual(websiteWantedPort(admin, { env: ownEnv({ OMEGA_WEBSITE_PORT: '42840' }) }), 42841);
  });

  test('websiteWantedPort: a one-web-target brand and config-less dirs stay on the classic base', () => {
    const brand = mkTmp('dev-ports-single-');
    fs.mkdirSync(path.join(brand, 'config'), { recursive: true });
    fs.writeFileSync(path.join(brand, 'config', 'omega.json5'), `{
    brand: { id: 'acme', name: 'Acme' },
    targets: { web: { type: 'web' } },
  }`);
    const web = path.join(brand, 'targets', 'web');
    fs.mkdirSync(web, { recursive: true });

    assert.strictEqual(websiteWantedPort(web), 4000);
    assert.strictEqual(websiteWantedPort(mkTmp('dev-ports-bare-')), 4000, 'no config → classic base, never a dev-loop failure');
  });

  test('devPortsOption: the classic floor, the backend map over it, this server\'s port on top', () => {
    const { CLASSIC_PORTS } = require('../../../dist/vendor/config/index.js');
    const { website, publish } = bumpedBrand({ auth: 9100, firestore: 8081, hosting: 5003 });

    const dev = devPortsOption(website, 4001, 'https://localhost:4001');
    assert.deepStrictEqual(dev(), {
      // The classic map is the FLOOR, from @omega.js/config: nothing in the
      // browser carries a copy of these numbers, so a page always receives a
      // COMPLETE map, with the live stack's resolved numbers over it.
      ports: { ...CLASSIC_PORTS, auth: 9100, firestore: 8081, hosting: 5003, website: 4001 },
      origin: 'https://localhost:4001',
      authEmulatorProxy: true,
    }, 'the sibling backend map rides over the classics, under this server\'s own port');

    // The emulator restarted onto different numbers: the NEXT read carries them
    // (a boot-time read would still be handing out 9100 here)
    publish({ auth: 9200, firestore: 8181, hosting: 5103 });
    assert.deepStrictEqual(dev().ports, { ...CLASSIC_PORTS, auth: 9200, firestore: 8181, hosting: 5103, website: 4001 });

    // A website-only dev session publishes its own port over the classic floor,
    // never a stale guess and never a hole for the browser to assume through
    const standalone = mkTmp('dev-ports-standalone-');
    assert.deepStrictEqual(devPortsOption(standalone, 4000, 'http://localhost:4000')().ports, { ...CLASSIC_PORTS, website: 4000 });
  });

  test('the dev website ORIGIN is a resolved fact: published beside the map, carried in the chrome', () => {
    const { readSiblingOrigin } = require('../../../dist/vendor/config/index.js');
    const { website, brand } = bumpedBrand({ auth: 9100 });

    // Protocol is not derivable from a port number: https when the mkcert proxy
    // fronts the public port, http when it could not (`--no-https`, no mkcert)
    assert.strictEqual(devWebsiteOrigin(4001, true), 'https://localhost:4001');
    assert.strictEqual(devWebsiteOrigin(4001, false), 'http://localhost:4001');

    // The chrome every client reads carries it beside the ports
    assert.strictEqual(devPortsOption(website, 4001, devWebsiteOrigin(4001, true))().origin, 'https://localhost:4001');

    // And so does the ports file, so a sibling target's BUILD can bake it
    writePortsFile(website, { website: 4001 }, { origin: devWebsiteOrigin(4001, true) });
    assert.strictEqual(readSiblingOrigin(path.join(brand, 'targets', 'extension')), 'https://localhost:4001', 'the extension target beside it reads the resolved origin, protocol included');
    assert.deepStrictEqual(readPortsFile(website), { website: 4001 }, 'the port map reads back unchanged');
  });

  test('the built dev snapshot carries the BUMPED emulator ports, refreshed per build', async () => {
    const { website, publish } = bumpedBrand({ auth: 9100, firestore: 8081, hosting: 5003 });
    const dev = devPortsOption(website, 4001);

    const { CLASSIC_PORTS } = require('../../../dist/vendor/config/index.js');

    const first = await buildWith(miniData, { environment: 'development', dev }, 'dev-ports-render-1');
    assert.ok(first.get('/'), 'the dev page rendered');
    assert.deepStrictEqual(buildChrome(first).ports, { ...CLASSIC_PORTS, auth: 9100, firestore: 8081, hosting: 5003, website: 4001 }, 'the browser is handed the map of the stack that is ACTUALLY running, over the classic floor');

    // Emulator restart between builds: the next build writes the new numbers,
    // because the ports file is read on the way in and not once at boot
    publish({ auth: 9200, firestore: 8181, hosting: 5103 });
    const second = await buildWith(miniData, { environment: 'development', dev }, 'dev-ports-render-2');
    assert.deepStrictEqual(buildChrome(second).ports, { ...CLASSIC_PORTS, auth: 9200, firestore: 8181, hosting: 5103, website: 4001 });
  });

  test('boot order website-then-backend: the SERVED /build.js carries the backend map, no rebuild in between', { skip: DEV_SERVER_SKIP }, async (t) => {
    const { CLASSIC_PORTS } = require('../../../dist/vendor/config/index.js');
    const { website, publish } = bumpedBrand(null);
    const { website: port } = await freePorts(['website']);
    const dev = devPortsOption(website, port);

    // The website build finishes in under a second while the backend seeds for
    // minutes, so the snapshot it writes carries the website-only map
    const pages = await buildWith(miniData, { environment: 'development', dev }, 'dev-ports-serve');
    const out = mkTmp('dev-ports-serve-');
    const buildJs = path.join(out, 'build.js');
    fs.writeFileSync(buildJs, pages.get('/build.js'));
    fs.writeFileSync(path.join(out, 'index.html'), pages.get('/'));
    assert.deepStrictEqual(servedChrome(fs.readFileSync(buildJs, 'utf8')).ports, { ...CLASSIC_PORTS, website: port }, 'the written snapshot is stale by construction: the emulator suite came up after it, so only the classic floor is under this server\'s own port');

    // The REAL dev server, handed the REAL options object the dev loop builds:
    // a rewrite that only works outside eleventy's response wrapper (the one
    // that injects the live-reload script) proves nothing.
    const server = devServer('dev-ports-346', out, port, dev);
    t.after(() => server.close());

    // The emulator suite lands, minutes in: nothing changed under src/, so no
    // rebuild ever runs, and the very next request for thefile carries the map
    publish({ auth: 9100, firestore: 8081, hosting: 5003 });
    const served = await navigate(port, '/build.js');
    assert.deepStrictEqual(servedChrome(served), {
      ports: { ...CLASSIC_PORTS, auth: 9100, firestore: 8081, hosting: 5003, website: port },
      authEmulatorProxy: true,
    }, 'the served snapshot is handed the stack that is ACTUALLY running');

    // Mid-session emulator restart onto bumped numbers: same story, next request
    publish({ auth: 9200, firestore: 8181, hosting: 5103 });
    assert.deepStrictEqual(servedChrome(await navigate(port, '/build.js')).ports, { ...CLASSIC_PORTS, auth: 9200, firestore: 8181, hosting: 5103, website: port });

    // The page is untouched by the rewrite, and still gets eleventy's live-reload
    const page = await navigate(port, '/');
    assert.ok(page.includes('/.11ty/reload-client.js'), 'a page is served as it was built, live-reload and all');

    // The written file is ADVISORY: dist on disk is byte-for-byte what the build wrote
    assert.deepStrictEqual(servedChrome(fs.readFileSync(buildJs, 'utf8')).ports, { ...CLASSIC_PORTS, website: port });
  });

  test('the serve-time rewrite is /build.js only: no asset, no page', { skip: DEV_SERVER_SKIP }, async (t) => {
    const { website } = bumpedBrand({ auth: 9100 });
    const { website: port } = await freePorts(['website']);
    const dev = devPortsOption(website, port);
    const out = mkTmp('dev-ports-untouched-');

    // A page (a redirect stub) and a js bundle whose SOURCE reads exactly like
    // the snapshot's dev statement: the PATH is all that stands between them and
    // a rewrite, so a bundle that quotes it is served verbatim.
    const stub = '<!doctype html>\n<html><head><meta http-equiv="refresh" content="0; url=/signin"></head><body></body></html>\n';
    const bundle = 'self.OMEGA_BUILD_JSON.config.dev = {"ports":{"website":1}};\nexport default {};\n';
    fs.writeFileSync(path.join(out, 'redirect.html'), stub);
    fs.mkdirSync(path.join(out, 'assets', 'js'), { recursive: true });
    fs.writeFileSync(path.join(out, 'assets', 'js', 'main.js'), bundle);

    const server = devServer('dev-ports-346-untouched', out, port, dev);
    t.after(() => server.close());

    assert.strictEqual(await navigate(port, '/assets/js/main.js'), bundle, 'a js bundle is served verbatim');
    const served = await navigate(port, '/redirect');
    assert.strictEqual(served.replace(/<script type="module" integrity=[^>]+><\/script>/, ''), stub, 'a page is its own markup plus eleventy\'s live-reload script, and nothing else');
  });

  test('a production build writes no dev chrome at all', async () => {
    const pages = await buildWith(miniData, { environment: 'production' }, 'dev-ports-render-prod');
    const buildJson = readBuildJson(pages);

    assert.strictEqual(buildJson.config.environment, 'production');
    // The statement is always there, so the shape is one shape everywhere and the
    // serve-time rewrite has one line to find; `null` is what a build with no
    // local stack writes, and no port map can ever ship in it.
    assert.ok(pages.get('/build.js').includes('self.OMEGA_BUILD_JSON.config.dev = null;'));
    assert.strictEqual(buildJson.config.dev, null);
  });

  test('devServerOptions: auth-emulator proxy + clean-url + image fallback middleware', () => {
    const { devServerOptions } = require('../../../dist/commands/dev.js');
    const options = devServerOptions('/tmp/site-out');

    assert.strictEqual(options.middleware.length, 3);
    assert.ok(options.middleware.every((fn) => typeof fn === 'function'));
  });

  test('devAuthEmulator middleware: the proxy target follows the LIVE map, per request', async (t) => {
    const { devServerOptions } = require('../../../dist/commands/dev.js');
    const open = [];
    t.after(() => Promise.all(open.map((server) => new Promise((resolve) => server.close(resolve)))));

    // Two real stand-in emulators: the "foreign" one squatting the port this
    // session started on, and this brand's, which came up later on a bumped one
    const listen = async (label) => {
      const server = http.createServer((req, res) => {
        res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
        res.end(label);
      });
      await new Promise((resolve) => server.listen({ port: 0, host: '127.0.0.1' }, resolve));
      open.push(server);
      return { server, port: server.address().port };
    };
    const foreign = await listen('foreign-emulator');
    const ours = await listen('our-emulator');

    // The live map: empty at boot (the backend had not published yet), then the
    // brand's own suite lands on its bumped port
    let live = foreign.port;
    const middleware = devServerOptions('/tmp/site-out-live', () => live).middleware[0];
    const site = http.createServer((req, res) => middleware(req, res, () => {
      res.writeHead(200);
      res.end('site');
    }));
    await new Promise((resolve) => site.listen({ port: 0, host: '127.0.0.1' }, resolve));
    open.push(site);
    const url = `http://127.0.0.1:${site.address().port}/identitytoolkit.googleapis.com/v1/accounts:lookup?key=k`;
    const get = async () => (await fetch(url, { signal: AbortSignal.timeout(5000) })).text();

    assert.strictEqual(await get(), 'foreign-emulator');

    live = ours.port;
    assert.strictEqual(await get(), 'our-emulator', 'no dev-server restart: the very next auth call goes to the stack that is running now');
  });

  test('devCleanUrls middleware: /signin, /signin/ and dotted slugs resolve to flat .html files', () => {
    const { devServerOptions } = require('../../../dist/commands/dev.js');
    const out = mkTmp('dev-clean-urls-');
    fs.writeFileSync(path.join(out, 'signin.html'), 'x');
    fs.mkdirSync(path.join(out, 'updates'));
    fs.writeFileSync(path.join(out, 'updates', 'v1.0.0.html'), 'x');
    fs.writeFileSync(path.join(out, 'real.txt'), 'x');

    const middleware = devServerOptions(out).middleware[1];
    const rewritten = (url) => {
      const req = { url };
      middleware(req, {}, () => {});
      return req.url;
    };

    assert.strictEqual(rewritten('/signin'), '/signin.html', 'extensionless page resolves');
    assert.strictEqual(rewritten('/signin/'), '/signin.html', 'stray trailing slash strips (legacy serve.js contract)');
    assert.strictEqual(rewritten('/signin?next=/account'), '/signin.html?next=/account', 'query survives');
    assert.strictEqual(rewritten('/updates/v1.0.0'), '/updates/v1.0.0.html', 'dotted slug is a page URL too');
    assert.strictEqual(rewritten('/real.txt'), '/real.txt', 'real files pass through');
    assert.strictEqual(rewritten('/missing'), '/missing', 'no .html candidate: untouched');
    assert.strictEqual(rewritten('/%E0%A4%A'), '/%E0%A4%A', 'malformed percent-escape falls through instead of throwing URIError');
  });

  test('devAuthEmulator middleware: the emulator surface answers on the SITE origin, everything else falls through', { skip: DEV_SERVER_SKIP }, async () => {
    const { devServerOptions } = require('../../../dist/commands/dev.js');

    // A real stand-in emulator on a real socket: the proxy is plumbing, and
    // plumbing is only proven by traffic actually arriving
    const seen = [];
    const emulator = http.createServer((req, res) => {
      seen.push(req.url);
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`emulator:${req.url}`);
    });
    await new Promise((resolve) => emulator.listen({ port: 0, host: '127.0.0.1' }, resolve));
    const emulatorPort = emulator.address().port;

    // A real site server, its `res` through ELEVENTY'S OWN wrapper, which defers a
    // text/html writeHead into a replay queue to inject live-reload. Proxying with
    // writeHead + pipe crashes the dev server on that replay (ERR_HTTP_HEADERS_SENT),
    // which a bare http server never sees: the wrapper is this middleware's contract.
    const middleware = devServerOptions('/tmp/site-out', emulatorPort).middleware[0];
    const site = http.createServer((req, res) => middleware(req, wrapResponse(res, (html) => `${html}<!--livereload-->`), () => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end('site');
    }));
    await new Promise((resolve) => site.listen({ port: 0, host: '127.0.0.1' }, resolve));
    const sitePort = site.address().port;

    // Timeout, because a broken wrapper does not answer wrong: it kills the
    // response and hangs the request
    const get = async (url) => {
      const response = await fetch(`http://127.0.0.1:${sitePort}${url}`, { signal: AbortSignal.timeout(5000) });
      return { status: response.status, body: await response.text() };
    };

    // The OAuth handler and the helper iframe: BOTH first-party now, which is
    // the whole point; they share one storage partition with the page
    assert.deepStrictEqual(await get('/emulator/auth/handler?apiKey=k&providerId=google.com'), {
      status: 200,
      body: 'emulator:/emulator/auth/handler?apiKey=k&providerId=google.com',
    });
    assert.deepStrictEqual(await get('/emulator/auth/iframe?apiKey=k&appName=%5BDEFAULT%5D'), {
      status: 200,
      body: 'emulator:/emulator/auth/iframe?apiKey=k&appName=%5BDEFAULT%5D',
    });

    // The REST surface the SDK addresses as <emulator origin>/<apiHost><path>
    assert.strictEqual((await get('/identitytoolkit.googleapis.com/v1/accounts:lookup?key=k')).body, 'emulator:/identitytoolkit.googleapis.com/v1/accounts:lookup?key=k');
    assert.strictEqual((await get('/securetoken.googleapis.com/v1/token?key=k')).body, 'emulator:/securetoken.googleapis.com/v1/token?key=k');

    // Out-of-band action links ride the same prefix
    assert.strictEqual((await get('/emulator/action?mode=verifyEmail')).body, 'emulator:/emulator/action?mode=verifyEmail');

    // Page URLs are untouched: no prefix can collide with one, including a
    // near-miss that merely starts with the same letters. Their HTML still gets
    // the wrapper's live-reload injection; the emulator's pages above do not.
    assert.strictEqual((await get('/signin')).body, 'site<!--livereload-->');
    assert.strictEqual((await get('/emulator-notes')).body, 'site<!--livereload-->');
    assert.strictEqual(seen.length, 5, 'only the emulator surface was proxied');

    // A website-only dev session (no emulator) gets a named 502, not a hang
    await new Promise((resolve) => emulator.close(resolve));
    const dead = await get('/emulator/auth/handler?apiKey=k&providerId=google.com');
    assert.strictEqual(dead.status, 502);
    assert.match(dead.body, new RegExp(`port ${emulatorPort}`));

    await new Promise((resolve) => site.close(resolve));
  });

  test('devAuthEmulator middleware: a non-loopback client never reaches the emulator', () => {
    const { devServerOptions } = require('../../../dist/commands/dev.js');
    const middleware = devServerOptions('/tmp/site-out', 9099).middleware[0];

    // The emulator binds loopback only, on purpose; the site listens on every
    // interface. A LAN client hitting the proxied surface must fall through to
    // the normal 404 instead of being bridged to the emulator.
    let fellThrough = false;
    const req = {
      url: '/identitytoolkit.googleapis.com/v1/accounts:signUp?key=k',
      method: 'POST',
      headers: {},
      socket: { remoteAddress: '192.168.86.42' },
    };
    middleware(req, {}, () => { fellThrough = true; });
    assert.strictEqual(fellThrough, true, 'a LAN client falls through, the emulator stays loopback-only');
  });

  test('a run over the dist/ of an earlier one leaves the folder of the target as it was', { timeout: VERB_CASE_TIMEOUT }, async (t) => {
    const { dir, dev } = await startDevRun(t, {});
    dev.child.kill('SIGTERM');
    await dev.done;
    // Moves when anything in the folder is made, renamed or removed
    const changedAt = () => fs.statSync(dir, { bigint: true }).ctimeNs;
    const before = changedAt();

    await startDevRun(t, {}, { dir });

    assert.strictEqual(changedAt(), before);
  });

  test('applyDevSiteUrl: dev builds link to the local origin, never the live site', () => {
    const { applyDevSiteUrl } = require('../../../dist/commands/dev.js');
    const siteData = { url: 'https://playground.omegajs.dev', brand: { url: 'https://playground.omegajs.dev' } };

    // site.url IS the resolved dev origin: the same one the ports file and the
    // page chrome publish, never a second derivation of it
    applyDevSiteUrl(siteData, devWebsiteOrigin(4000, false));
    assert.strictEqual(siteData.url, 'http://localhost:4000', 'site.url is the dev origin');

    applyDevSiteUrl(siteData, devWebsiteOrigin(4001, false));
    assert.strictEqual(siteData.url, 'http://localhost:4001', 'bumped port carries through');

    applyDevSiteUrl(siteData, devWebsiteOrigin(4000, true));
    assert.strictEqual(siteData.url, 'https://localhost:4000', 'https flag flips the scheme (mkcert proxy live)');
  });
});
