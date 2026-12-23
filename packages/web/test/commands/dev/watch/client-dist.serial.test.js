/**
 * The site must watch @omega.js/client's dist. The client is no source layer: it
 * enters the bundle through an esbuild alias resolved ONCE at boot, so the asset
 * lane's watched set does not cover it.
 *
 * Two shapes, because the dist arrives BOTH ways: prepare:watch copies one changed
 * file in place, and a full `npm run prepare` deletes the whole dir and writes it
 * again, which kills a watch handle keyed to the dir that went away. The assertion
 * reads the BUILT bundle for bytes only the client could have contributed.
 */
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const assert = require('node:assert/strict');
const { describe, test, mkTmp } = require('@omega.js/web/test');

const { buildAssets } = require('../../../../dist/assets.js');
const { watchAssetSources } = require('../../../../dist/commands/dev.js');

// The rebuild timeout scales with the lane's load knob and with this
// machine's measured contention.
const { buildRecorder, caseTimeoutMs, saveUntilHeard, waitForQuiet, waitForRebuild } = require('../../../lib/timeouts.js');
// A recursive watcher is not listening the instant it is created (the rescan
// lane pays the same settle window in live-decisions.serial.test.js).
const SETTLE_MS = 500;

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
 * The fixture client's whole dist: its entry, and the two subpaths web's own modules import, the
 * icon core (runtime/icons.js) and the logger factory (core/js/libs/logger.js).
 * @param {string} marker - what the entry carries into the bundle
 * @returns {Object<string, string>} `{ relativePath: contents }`
 */
const clientDistFiles = (marker) => ({
  'index.js': clientEntry(marker),
  'modules/icon-core.js': "export const ICONS_DIR = 'icons'; export function candidateRelPaths() { return []; }",
  'modules/logger.js': 'export const runtimeLogger = () => () => ({});',
});

/**
 * A minimal site whose ONLY interesting input is the client: one asset layer
 * with a main.js that boots the client, and a fixture `@omega.js/client`
 * package dist the build aliases to — the client tree lives outside the target
 * root, exactly as a real (linked or installed) one does.
 */
function app() {
  const root = mkTmp('omega-client-dist-');
  const clientDist = path.join(mkTmp('omega-client-pkg-'), 'dist');
  const write = (base) => (rel, contents) => {
    const abs = path.join(base, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, contents);
  };
  const writeTarget = write(root);
  const writeClient = write(clientDist);
  const writeClientDist = (marker) => Object.entries(clientDistFiles(marker)).forEach(([rel, contents]) => writeClient(rel, contents));

  writeTarget('assets/js/main.js', [
    "import omega from '@omega.js/web/runtime';",
    'export default () => omega.initialize();',
  ].join('\n'));
  // The core layer the boot runtime's dev-mode dynamic import reaches through
  // the __main_assets__ alias — a stub, since the real core lib is not what
  // this suite is about.
  writeTarget('core/js/libs/dev.js', 'export default {};');

  writeClientDist('CLIENT-BEFORE');

  return {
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
        clientEntry: path.join(fixture.clientDist, 'index.js'),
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
  await delay(SETTLE_MS);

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
    /** Save until a build starts, then wait until the bundle carries the marker. */
    async edit(save, marker, message) {
      // A build an earlier write still causes would count as this save heard
      await waitForQuiet({
        events: () => builds.state.started,
        idle: () => builds.state.finished === builds.state.started,
        describe: builds.describe,
      });
      const before = builds.state.started;
      await saveUntilHeard({ save, heard: () => builds.state.started > before, message });
      await waitForRebuild({ read: bundle, pattern: new RegExp(marker), message, builds });
    },
  };
}

describe('client-dist-watch', () => {
  test('a file changed INSIDE the client dist rebuilds the site bundle', { timeout: caseTimeoutMs() }, async (t) => {
    const fixture = app();
    const site = await startWatch(t, fixture);

    assert.match(site.bundle(), /CLIENT-BEFORE/, 'the first build bundles the client as it stands');

    // The incremental shape: the client's own prepare:watch copies one changed
    // file into the existing dist.
    await site.edit(
      () => fixture.writeClient('index.js', clientEntry('CLIENT-AFTER-EDIT')),
      'CLIENT-AFTER-EDIT',
      'the client dist is a watched asset source: its change rebuilds the site',
    );
  });

  test('a client dist DELETED and rewritten whole rebuilds the site bundle', { timeout: caseTimeoutMs() }, async (t) => {
    const fixture = app();
    const site = await startWatch(t, fixture);

    assert.match(site.bundle(), /CLIENT-BEFORE/, 'the first build bundles the client as it stands');

    // The prepare shape: `npm run prepare` in the client wipes dist/ and writes it again, so the
    // watched root itself goes away for a stretch. One made again is the whole replacement too.
    await site.edit(
      async () => {
        fs.rmSync(fixture.clientDist, { recursive: true, force: true });
        await delay(SETTLE_MS);
        fixture.writeClientDist('CLIENT-AFTER-PREPARE');
      },
      'CLIENT-AFTER-PREPARE',
      'a replaced dist rebuilds the site: the watch re-arms onto the new directory',
    );

    // The half a surviving-but-dead handle fails silently: the replace landed,
    // and then nothing ever again.
    await site.edit(
      () => fixture.writeClient('index.js', clientEntry('CLIENT-AFTER-REARM')),
      'CLIENT-AFTER-REARM',
      'every later client edit lands too: the re-armed watch stayed live',
    );
  });
});
