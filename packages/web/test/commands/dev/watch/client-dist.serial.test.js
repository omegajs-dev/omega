/**
 * The site must watch @omega.js/client's dist. The client is no source layer: it
 * enters the bundle as a library web declares, looked up from web's own folder, so
 * the asset lane's watched set does not cover it.
 *
 * Two shapes, because the dist arrives BOTH ways: prepare:watch copies one changed
 * file in place, and a full `npm run prepare` deletes the whole dir and writes it
 * again. The assertion reads the BUILT bundle for bytes only the client could have
 * contributed. The last case is the asset watch itself: how many builds a save is.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, mkTmp, writeTree, silentWatch } = require('@omega.js/web/test');

const { packedBrand } = require('../../../../dist/vendor/devkit/test/packed-brand.js');
const { LINK_TYPE } = require('../../../../dist/vendor/devkit/test/fixture-links.js');
const { savesTold } = require('../../../../dist/vendor/devkit/test/saves-told.js');
const { watchAssetSources } = require('../../../../dist/commands/dev.js');
const { WEB, CLIENT_DIR } = require('../../../lib/web-target.js');

// The rebuild timeout scales with the lane's load knob and with this
// machine's measured contention.
const { buildRecorder, caseTimeoutMs, rebuildTimeoutMs, waitForRebuild } = require('../../../lib/timeouts.js');

// The fixture client's entry: the base class the web runtime instance
// (runtime/omega.js) extends, marked with the string the built bundle must
// carry. The marker rides a method BODY: dev builds skip minification, but
// nothing keeps an unreferenced constant alive through bundling.
const clientEntry = (marker) => [
  'export class Omega {',
  `  async initialize() { return '${marker}'; }`,
  '}',
].join('\n');

/**
 * A minimal site whose ONLY interesting input is the client: one asset layer
 * with a main.js that boots the client, built by a web package of the case's own
 * beside a client package of its own, the entry the fixture's and the rest as it
 * ships. The client is linked, as in a brand that works on omega: its real folder is
 * outside every node_modules, since an installed one does not change and gets no look.
 */
function app() {
  const root = mkTmp('omega-client-dist-');
  const brand = packedBrand({}, 'omega-client-brand-', [WEB, CLIENT_DIR]);
  const installed = path.join(brand, 'node_modules', '@omega.js');
  const checkout = path.join(brand, 'client');
  fs.renameSync(path.join(installed, 'client'), checkout);
  fs.symlinkSync(checkout, path.join(installed, 'client'), LINK_TYPE);
  const clientDist = path.join(installed, 'client', 'dist');
  const write = (base) => (rel, contents) => {
    const abs = path.join(base, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, contents);
  };
  const writeTarget = write(root);
  const writeClient = write(clientDist);
  const writeClientDist = (marker) => {
    fs.cpSync(path.join(CLIENT_DIR, 'dist'), clientDist, { recursive: true });
    writeClient('index.js', clientEntry(marker));
  };

  writeTarget('assets/js/main.js', [
    "import omega from '@omega.js/web/runtime';",
    'export default () => omega.initialize();',
  ].join('\n'));
  // The core layer the boot runtime's dev-mode dynamic import reaches through
  // the __main_assets__ alias — a stub, since the real core lib is not what
  // this suite is about.
  writeTarget('core/js/libs/dev.js', 'export default {};');

  writeClient('index.js', clientEntry('CLIENT-BEFORE'));

  return {
    web: path.join(installed, 'web'),
    assets: path.join(root, 'assets'),
    core: path.join(root, 'core'),
    out: path.join(root, '_site'),
    clientDist,
    writeClient,
    writeClientDist,
  };
}

/**
 * Build the fixture's assets the way the dev loop builds them (dev mode: stable
 * names, no minify) and arm the asset lane's watchers over it.
 */
async function startWatch(t, fixture) {
  // What the watcher actually did, for a timeout's failure message —
  // here the asset build IS the rebuild, so it records itself.
  const builds = buildRecorder();
  const { buildAssets } = require(path.join(fixture.web, 'dist', 'assets.js'));
  const build = async (only) => {
    builds.onStart();
    try {
      return await buildAssets({
        layers: [fixture.assets],
        themeRoots: [],
        sectionRoots: [fixture.assets],
        themesDir: path.join(fixture.core, 'themes'),
        coreDir: fixture.core,
        outDir: fixture.out,
        dev: true,
        only,
      });
    } finally {
      builds.onFinish();
    }
  };

  await build();

  const watchers = watchAssetSources({
    dirs: [fixture.assets],
    clientDist: fixture.clientDist,
    build,
  });
  t.after(() => watchers.close());

  // Every built js file: splitting puts the client in a SHARED chunk, so which
  // file carries its bytes is esbuild's business, not this suite's.
  const bundle = () => {
    const jsDir = path.join(fixture.out, 'assets', 'js');
    const read = (dir) => fs.readdirSync(dir, { withFileTypes: true })
      .map((entry) => (entry.isDirectory()
        ? read(path.join(dir, entry.name))
        : fs.readFileSync(path.join(dir, entry.name), 'utf8')))
      .join('\n');
    return read(jsDir);
  };

  return {
    bundle,
    /** How many builds have started, the first one included. */
    built: () => builds.state.started,
    /** Wait until the bundle carries the marker. */
    carries: (marker, message) => waitForRebuild({ read: bundle, pattern: new RegExp(marker), message, builds }),
  };
}

describe('client-dist-watch', () => {
  test('a file changed INSIDE the client dist rebuilds the site bundle', { timeout: caseTimeoutMs() }, async (t) => {
    const fixture = app();
    const site = await startWatch(t, fixture);

    assert.match(site.bundle(), /CLIENT-BEFORE/, 'the first build bundles the client as it stands');

    // The incremental shape: the client's own prepare:watch copies one changed
    // file into the existing dist.
    fixture.writeClient('index.js', clientEntry('CLIENT-AFTER-EDIT'));
    await site.carries('CLIENT-AFTER-EDIT', 'the client dist is a watched asset source: its change rebuilds the site');
  });

  test('a client dist DELETED and rewritten whole is one build, and a later edit lands too', { timeout: caseTimeoutMs() }, async (t) => {
    silentWatch(t);
    const fixture = app();
    const site = await startWatch(t, fixture);

    assert.match(site.bundle(), /CLIENT-BEFORE/, 'the first build bundles the client as it stands');

    // The prepare shape: `npm run prepare` in the client wipes dist/ and writes it again, so the
    // watched root itself goes away for a stretch, and the watch has seen it gone.
    fs.rmSync(fixture.clientDist, { recursive: true, force: true });
    await savesTold();
    fixture.writeClientDist('CLIENT-AFTER-PREPARE');
    await site.carries('CLIENT-AFTER-PREPARE', 'a replaced dist rebuilds the site');

    fixture.writeClient('index.js', clientEntry('CLIENT-AFTER-REPLACE'));
    await site.carries('CLIENT-AFTER-REPLACE', 'every later client edit lands too');
    await savesTold();
    assert.strictEqual(site.built(), 3, 'the first build, one for the whole replacement and one for the later edit');
  });
});

describe('asset-source-watch', () => {
  test('a style saved is one build, for styles alone, and two saves during a build are one more after it', { timeout: caseTimeoutMs() }, async (t) => {
    silentWatch(t);
    const dir = writeTree({ 'css/main.scss': 'a { b: c; }', 'css/_part.scss': '', 'js/main.js': '' }, 'omega-asset-saves-');
    const save = (file) => fs.writeFileSync(path.join(dir, file), 'a { b: d; }');
    // Each build as it was asked for, and still running until the case ends it
    const asked = [];
    const ends = [];
    const build = (only) => {
      asked.push(only);
      const { promise, resolve } = Promise.withResolvers();
      ends.push(() => resolve({}));
      return promise;
    };
    const watch = watchAssetSources({ dirs: [dir], build });
    t.after(() => {
      ends.forEach((end) => end());
      return watch.close();
    });
    const builds = (count) => t.waitFor(() => assert.strictEqual(asked.length, count), { timeout: rebuildTimeoutMs() });

    save('css/main.scss');
    await builds(1);

    save('css/main.scss');
    await savesTold();
    save('css/_part.scss');
    await savesTold();
    assert.deepStrictEqual(asked, ['css'], 'no build starts beside the one that runs');

    ends[0]();
    await builds(2);
    ends[1]();
    await savesTold();
    assert.deepStrictEqual(asked, ['css', 'css']);
  });
});
