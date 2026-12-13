/**
 * The verts COMPANY-MODE proof (docs/web/ads-system.md,
 * sequencing 6), offline on local emulators. The OMEGA Playground backend boots
 * (`mgr emulator --no-seed`) and seeds a small `verts` inventory; raw fetches prove
 * the HTML unit, contextual scoring, no-fill, the redirect and whitelist scoping.
 * Then the consumer side is REAL code: The Daily Build's composed config feeds a
 * real @omega.js/client, whose resolveSource() + VertUnit.buildServeUrl() build
 * the URL that is fetched against the playground emulator, the production
 * derivation (company.url to api.<host>) asserted as URL math alongside.
 * A CI run or OMEGA_SKIP_E2E=1 skips it (e2eSkipReason).
 */
const assert = require('node:assert/strict');
const { describe, test, after, steps } = require('@omega.js/devkit/test');
const { e2eSkipReason, E2E_CASE_TIMEOUT } = require('@omega.js/devkit/test/e2e-harness');
const path = require('path');
const { createRequire } = require('module');
const { pathToFileURL } = require('url');
const { composeTargetConfig } = require('@omega.js/config');

const { startPlaygroundEmulator, stopPlaygroundEmulator, playgroundProjectId, PLAYGROUND_BACKEND } = require('./_emulator');

const ROOT = path.join(__dirname, '..', '..');
const NEWSFLASH_WEBSITE = path.join(ROOT, 'brands', 'newsflash-brand', 'targets', 'web');
const CLIENT_SRC = path.join(ROOT, 'packages', 'client', 'src');
const LOG_DIR = path.join(ROOT, '.temp', 'verts-e2e');

// The consumer's dev host: The Daily Build's pinned side-by-side port
const CONSUMER_HOST = 'localhost:4100';

// Seeded inventory: varied tags + weights, one whitelist-scoped vert. Verts that
// should be reachable everywhere blacklist nofill.example so the no-fill
// assertion has a deterministic parent (backend serve-suite convention).
const VERTS = [
  {
    id: 'playground-kit',
    enabled: true,
    title: 'The OMEGA Playground Kit',
    description: 'Everything the demo stack is built on, in one box.',
    button: 'Browse the kit',
    link: 'https://kit.playground.example/kit',
    image: '',
    footer: 'Sponsored by OMEGA Playground',
    weight: 5,
    targeting: { sites: [], categories: ['writing'], keywords: ['notes'] },
    whitelist: [],
    blacklist: ['nofill.example'],
  },
  {
    id: 'devnews-digest',
    enabled: true,
    title: 'The Build Radar Digest',
    description: 'Release radar and ship logs, weekly.',
    button: 'Subscribe',
    link: 'https://digest.buildtools.example/subscribe',
    image: '',
    footer: 'Sponsored by Build Tools Co',
    weight: 1,
    targeting: { sites: [], categories: ['dev-news'], keywords: ['ci'] },
    whitelist: [],
    blacklist: ['nofill.example'],
  },
  {
    id: 'dailybuild-exclusive',
    enabled: true,
    title: 'Daily Build Reader Offer',
    description: 'An offer only The Daily Build readers see.',
    button: 'Claim it',
    link: 'https://exclusive.pressroom.example/offer',
    image: '',
    footer: 'Sponsored by the Pressroom',
    weight: 1,
    targeting: { sites: [], categories: [], keywords: [] },
    whitelist: ['dailybuild.omegajs.dev'],
    blacklist: [],
  },
];

describe('verts company-mode e2e (OMEGA Playground serves, The Daily Build consumes)', { skip: e2eSkipReason(process.env) }, () => {
  const state = {};
  const step = steps();
  // Each case is one step of the proof: a failed one skips the rest.
  const proof = (name, fn) => test(name, { timeout: E2E_CASE_TIMEOUT }, step(fn));
  const base = () => `http://127.0.0.1:${state.ports.hosting}`;

  after(async () => {
    await stopPlaygroundEmulator(state.emulator);
  });

  proof('playground emulator boots (functions, firestore, hosting)', async () => {
    // --no-seed: personas are irrelevant to the verts proof, and skipping the seed keeps the suite fast.
    const { child, ports } = await startPlaygroundEmulator({ logDir: LOG_DIR, args: ['--no-seed'] });
    state.emulator = child;
    state.ports = ports;
    console.log(`    hosting :${ports.hosting}, firestore :${ports.firestore}`);
  });

  proof('verts inventory seeds into the emulator Firestore', async () => {
    // firebase-admin from the backend app's own resolution, pointed at the
    // emulator (host env): no credentials, nothing cloud.
    process.env.FIRESTORE_EMULATOR_HOST = `127.0.0.1:${state.ports.firestore}`;
    const backendRequire = createRequire(path.join(PLAYGROUND_BACKEND, 'package.json'));
    const projectId = playgroundProjectId();

    const admin = backendRequire('firebase-admin');
    if (admin.apps.length === 0) {
      admin.initializeApp({ projectId });
    }
    const db = admin.firestore();

    // Idempotent: wipe whatever a previous run left, then seed
    const existing = await db.collection('verts').get();
    for (const doc of existing.docs) {
      await doc.ref.delete();
    }
    for (const vert of VERTS) {
      await db.doc(`verts/${vert.id}`).set(vert);
    }

    console.log(`    ${VERTS.length} verts (project ${projectId})`);
  });

  proof('eligible vert serves as the self-contained HTML unit', async () => {
    const response = await fetch(`${base()}/omega/verts/serve?parent=${CONSUMER_HOST}&tags=writing,notes`);
    const body = await response.text();

    assert.strictEqual(response.status, 200, `serve should 200 (got ${response.status})`);
    assert.match(response.headers.get('content-type') || '', /text\/html/, 'response should be HTML');
    assert.ok(body.includes('The OMEGA Playground Kit'), 'tag-matched vert title should render');
    assert.ok(body.includes('omega-vert:set-dimensions'), 'unit should report dimensions via postMessage');
    assert.ok(body.includes('omega-vert:click'), 'unit should forward clicks via postMessage');
    assert.ok(body.includes('/omega/verts/redirect?id=playground-kit'), 'click link should ride the redirect route');
    assert.ok(body.includes('"http://localhost:4100"'), 'postMessage target origin should preserve the dev port');
    assert.ok(!body.includes('<script src') && !body.includes('<link'), 'unit must be self-contained');
    assert.ok(!body.includes('setInterval') && !body.includes('setTimeout'), 'unit must have no self-refresh timers');
  });

  proof('contextual scoring beats raw weight (5 of 5 rounds)', async () => {
    // devnews-digest (weight 1) scores 2 on these tags; playground-kit
    // (weight 5) scores 0: the top scorer must win every time
    for (let i = 0; i < 5; i++) {
      const response = await fetch(`${base()}/omega/verts/serve?parent=${CONSUMER_HOST}&tags=dev-news,ci`);
      const body = await response.text();
      assert.strictEqual(response.status, 200, `serve should 200 (got ${response.status})`);
      assert.ok(body.includes('id=devnews-digest'), `round ${i + 1}: tag-matched vert should beat the heavier untargeted vert`);
    }
  });

  proof('no eligible inventory → 204 no-fill', async () => {
    // nofill.example: verts 1-2 blacklist it; the whitelisted vert fails closed
    const response = await fetch(`${base()}/omega/verts/serve?parent=nofill.example`);
    assert.strictEqual(response.status, 204, `no-fill should 204 (got ${response.status})`);
  });

  proof('redirect 302s only to the stored link (+ UTM), fail-closed', async () => {
    const response = await fetch(
      `${base()}/omega/verts/redirect?id=devnews-digest&parent=dailybuild.omegajs.dev&brand=daily-build&url=https://evil.example/hijack`,
      { redirect: 'manual' },
    );
    assert.strictEqual(response.status, 302, `redirect should 302 (got ${response.status})`);

    const location = new URL(response.headers.get('location'));
    assert.strictEqual(location.origin + location.pathname, 'https://digest.buildtools.example/subscribe', 'redirect must land on the STORED link (never a caller-supplied url)');
    assert.strictEqual(location.searchParams.get('utm_source'), 'daily-build', 'utm_source should be the host brand id');
    assert.strictEqual(location.searchParams.get('utm_medium'), 'omega-vert', 'utm_medium should be omega-vert');
    assert.strictEqual(location.searchParams.get('utm_campaign'), 'devnews-digest', 'utm_campaign should be the vert id');

    const unknown = await fetch(`${base()}/omega/verts/redirect?id=no-such-vert`, { redirect: 'manual' });
    assert.strictEqual(unknown.status, 404, `unknown id should 404 (got ${unknown.status})`);
  });

  proof('whitelisted vert serves ONLY on its listed sub-brand host', async () => {
    const listed = await fetch(`${base()}/omega/verts/serve?parent=dailybuild.omegajs.dev&vertId=dailybuild-exclusive`);
    const listedBody = await listed.text();
    assert.strictEqual(listed.status, 200, `listed host should 200 (got ${listed.status})`);
    assert.ok(listedBody.includes('id=dailybuild-exclusive'), 'listed host should receive the whitelisted vert');

    // Another sub-brand pinning the same vert: the pin is ineligible, so
    // another vert serves or nothing does, but NEVER the whitelisted one
    const other = await fetch(`${base()}/omega/verts/serve?parent=site.example&vertId=dailybuild-exclusive`);
    const otherBody = other.status === 200 ? await other.text() : '';
    assert.ok(!otherBody.includes('id=dailybuild-exclusive'), 'a non-listed host must never receive the whitelisted vert');

    // And with everything else ineligible the whitelist fails CLOSED
    const closed = await fetch(`${base()}/omega/verts/serve?parent=nofill.example&vertId=dailybuild-exclusive`);
    assert.strictEqual(closed.status, 204, `whitelist must fail closed for unknown hosts (got ${closed.status})`);
  });

  proof('The Daily Build composes company-mode verts config (real @omega.js/config)', () => {
    const composed = composeTargetConfig(NEWSFLASH_WEBSITE, 'web').config;
    state.composed = composed;
    assert.strictEqual(composed.advertising?.providers?.inhouse?.source, 'company', 'inhouse source should be company');
    assert.strictEqual(composed.advertising?.fallback, 'inhouse', 'fallback should be inhouse');
    assert.strictEqual(composed.company?.url, 'https://playground.omegajs.dev', 'company.url should point at the parent');
    assert.deepStrictEqual(composed.advertising?.tags, ['dev-news', 'ci'], 'brand tags should compose');
  });

  proof('real @omega.js/client resolves the company source to the parent stack', async () => {
    const { ports, composed } = state;
    // Browser globals exactly as the client test suite provides them, then
    // the consumer's own dev identity: The Daily Build's pinned site port
    // and the resolved parent port map (the devkit harness channel).
    require(path.join(ROOT, 'packages', 'client', 'test', 'lib', 'setup.js'));
    global.window.location = {
      href: `http://${CONSUMER_HOST}/`,
      search: '',
      origin: `http://${CONSUMER_HOST}`,
      host: CONSUMER_HOST,
    };
    global.window.__OMEGA_DEV_PORTS__ = { hosting: ports.hosting };

    const { Omega } = await import(pathToFileURL(path.join(CLIENT_SRC, 'index.js')).href);
    const omega = new Omega();
    state.omega = omega;

    await omega.initialize({
      runtime: 'web',
      environment: 'development',
      brand: composed.brand,
      advertising: composed.advertising,
      company: composed.company,
      firebase: { app: { enabled: false } },
      sentry: { enabled: false },
      // No version check: its interval would hold the suite's process open after the last case.
      refreshNewVersion: { enabled: false },
    });

    const source = omega.verts.resolveSource();
    assert.strictEqual(source, `http://127.0.0.1:${ports.hosting}`, `company source should resolve to the parent emulator (got ${source})`);

    // The production derivation of the SAME company.url: the api URL a
    // deployed sub-brand would hit
    const production = omega.getApiUrl('production', composed.company.url);
    assert.strictEqual(production, 'https://api.playground.omegajs.dev', `production derivation should prepend api. (got ${production})`);

    console.log(`    ${source}`);
  });

  proof('consumer-built serve request lands on the parent inventory (the REAL hop)', async () => {
    const { ports, omega } = state;
    const { VertUnit } = await import(pathToFileURL(path.join(CLIENT_SRC, 'modules', 'verts.js')).href);

    const source = omega.verts.resolveSource();
    const unit = new VertUnit(omega, omega.doc, {}, {
      source,
      tags: omega.config.advertising.tags,
    });
    const serveUrl = unit.buildServeUrl();

    // The URL the consumer module built, requested for real
    assert.ok(serveUrl.startsWith(`http://127.0.0.1:${ports.hosting}/omega/verts/serve?`), `consumer URL should target the parent serve route (got ${serveUrl})`);
    assert.ok(serveUrl.includes(`parent=${encodeURIComponent(CONSUMER_HOST)}`), 'consumer URL should carry its own host as parent');
    assert.ok(serveUrl.includes('tags=dev-news%2Cci'), 'consumer URL should carry the brand tags');

    const response = await fetch(serveUrl);
    const body = await response.text();
    assert.strictEqual(response.status, 200, `parent should fill the consumer request (got ${response.status})`);
    assert.ok(body.includes('The Build Radar Digest'), "the consumer's tags should select the parent's tag-matched vert");
    assert.ok(body.includes('id=devnews-digest'), 'served unit should be parent inventory');
    assert.ok(body.includes('"http://localhost:4100"'), "postMessage target origin should be the CONSUMER's dev origin (port preserved)");

    console.log(`    ${serveUrl.split('?')[0]} → 200`);
  });
});
