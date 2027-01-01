/**
 * Bookmark service tests — link derivation from new-world config shapes
 * (single monorepo repo, unslugged Stripe, per-target backend API link) and
 * the WebSocket sync against a REAL ws client standing in for the
 * extension: ack → success, refusal → failed, no-connection timeout or a
 * port in use → warned, non-interactive → clean skip, dry-run → planned
 * groups with no server opened.
 */
const { once } = require('node:events');
const assert = require('node:assert/strict');
const { describe, test, ownEnv, freePort, captureConsole, SPAWN_TIMEOUT } = require('@omega.js/devkit/test');
const WebSocket = require('ws');

const { run } = require('../../src/services/bookmark/index.js');
const { generateLinks } = require('../../src/services/bookmark/ensure/sync.js');
const { OPERATIONS, SERVICE_ORDER } = require('../../src/config.js');
const { operationsOf, ended, assertRefusedAlone, unsaid } = require('../lib/changes.js');
const { openTtyPrompt } = require('../lib/interactive.js');

const FULL_CONFIG = {
  brand: { id: 'fixture', name: 'Fixture Brand', url: 'https://fixture.example' },
  cloud: { config: { projectId: 'fixture-project' } },
  analytics: { providers: { google: { accountId: '111', propertyId: '222' } } },
  repo: { provider: 'github', owner: 'fixture-org' },
  payment: { providers: { stripe: { publishableKey: 'pk_fixture' } } },
};

function runService(context) {
  return run({
    brandId: context.brandConfig.brand.id,
    brandRoot: context.brandRoot || '/nonexistent',
    brandConfig: context.brandConfig,
    targets: context.targets || [],
    operations: OPERATIONS.bookmark,
    options: context.options || {},
    serviceData: {},
  });
}

/** A sync at a terminal, which waits for the extension on `port`. No cloud project, so no `gcloud` is asked for its functions. */
function syncOn(t, port, vars = {}) {
  const tty = openTtyPrompt();
  t.after(() => tty.close());
  return runService({
    brandConfig: { brand: FULL_CONFIG.brand, repo: { owner: 'o' } },
    options: { env: ownEnv({ OMEGA_EXTENSION_PORT: String(port), ...vars }) },
  });
}

/**
 * The extension: a real client that dials `port` until the service listens there.
 * @param {import('node:test').TestContext} t - The case's context
 * @param {number} port
 * @returns {Promise<{ message: object, answer: function(object): void, leave: function(): void }>} What it was sent, and
 *   the ways to answer it and to close without a word
 */
function extensionOn(t, port) {
  return t.waitFor(() => new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    ws.on('error', reject); // the service does not listen yet
    // The case ends once its socket is closed: `ws` clears a timer of its own then, and on the
    // next case's paused clock that would take out a timer of that case
    ws.on('open', () => t.after(() => (ws.readyState === WebSocket.CLOSED ? null : once(ws, 'close'))));
    ws.on('message', (data) => resolve({
      message: JSON.parse(data.toString()),
      answer: (reply) => ws.send(JSON.stringify(reply)),
      leave: () => ws.close(),
    }));
  }), { timeout: SPAWN_TIMEOUT });
}

describe('bookmark', () => {
  // ─── link derivation ─────────────────────────────────────────────────────────
  test('bookmark: full config derives every group with new-world shapes', () => {
    const targets = [{ name: 'backend', target: 'backend' }, { name: 'web', target: 'web' }];
    const links = generateLinks(FULL_CONFIG, targets, { deployedFunctions: ['omega_api', 'omega_signup'] });

    assert.deepStrictEqual(Object.keys(links), ['Cloud', 'Firebase', 'Analytics', 'Search', 'Stripe', 'GitHub', 'Live']);

    // Cloud: 3 console links + separator + one log link per deployed function
    assert.strictEqual(links.Cloud.length, 6);
    const { title, url } = links.Cloud[4];
    assert.strictEqual(title, 'omega_api()');
    assert.ok(decodeURIComponent(url).includes('resource.labels.service_name="omega-api"'), `its log link asks for the service it runs as: ${url}`);

    // Analytics URLs embed accountId + propertyId
    assert.ok(links.Analytics[0].url.includes('#/a111p222/'));

    // Search Console keyed by the sc-domain of brand.url
    assert.ok(links.Search[0].url.includes('sc-domain:fixture.example'));

    // Stripe links carry NO account slug (per-brand keys)
    assert.ok(links.Stripe.every((l) => l.url.startsWith('https://dashboard.stripe.com/')));

    // GitHub: the brand's SOURCE monorepo, always `<brand.id>-omega`
    assert.deepStrictEqual(links.GitHub.map((l) => l.url), [
      'https://github.com/fixture-org/fixture-omega',
      'https://github.com/fixture-org/fixture-omega/actions',
    ]);

    // Live: website + API subdomain (backend target present)
    assert.deepStrictEqual(links.Live.map((l) => l.url), ['https://fixture.example', 'https://api.fixture.example']);
  });

  test('bookmark: the Search Console links of a brand.url with a slash at its end name the bare domain', () => {
    const { Search } = generateLinks({ brand: { id: 'p', url: 'https://example.com/' } });

    assert.deepStrictEqual([...new Set(Search.map(({ url }) => new URL(url).searchParams.get('resource_id')))], ['sc-domain:example.com']);
  });

  test('bookmark: groups with unmet inputs are absent', () => {
    const links = generateLinks({ brand: { id: 'bare', name: 'Bare' } }, []);
    assert.deepStrictEqual(links, {});

    // The source repo derives from the owner plus the brand id; no backend target
    // means no API link
    const partial = generateLinks(
      { brand: { id: 'p', url: 'https://p.example' }, repo: { owner: 'o' } },
      [{ name: 'web', target: 'web' }],
    );
    assert.deepStrictEqual(Object.keys(partial), ['Search', 'GitHub', 'Live']);
    assert.strictEqual(partial.GitHub[0].url, 'https://github.com/o/p-omega');
    assert.deepStrictEqual(partial.Live.map((l) => l.title), ['Website']);
  });

  test('bookmark: the links address the SOURCE repo the one derivation names', () => {
    // No repo name is configurable anywhere: the owner plus `<brand.id>-omega` IS
    // the address, so a link can never point at a repo that does not exist.
    const links = generateLinks(
      { brand: { id: 'acme', url: 'https://acme.example' }, repo: { owner: 'Acme-Org' } },
      [{ name: 'web', target: 'web' }],
    );

    assert.deepStrictEqual(links.GitHub.map((l) => l.url), [
      'https://github.com/Acme-Org/acme-omega',
      'https://github.com/Acme-Org/acme-omega/actions',
    ]);
  });

  test('bookmark: a brand on a default Pages host links its API at the project\'s Cloud Functions address', () => {
    const links = generateLinks(
      { brand: { id: 'dreamr', url: 'https://dreamr-design.github.io/dreamr-web' }, cloud: { config: { projectId: 'dreamr-app' } } },
      [{ name: 'backend', target: 'backend' }, { name: 'web', target: 'web' }],
    );

    assert.deepStrictEqual(links.Live.map((l) => l.url), [
      'https://dreamr-design.github.io/dreamr-web',
      'https://us-central1-dreamr-app.cloudfunctions.net/omega_api',
    ]);
  });

  // ─── registration ────────────────────────────────────────────────────────────
  test('bookmark: registered between migrations and testing', () => {
    assert.strictEqual(SERVICE_ORDER[SERVICE_ORDER.indexOf('migrations') + 1], 'bookmark');
    assert.strictEqual(SERVICE_ORDER[SERVICE_ORDER.indexOf('bookmark') + 1], 'testing');
    assert.deepStrictEqual(OPERATIONS.bookmark.map((op) => op.name), ['sync']);
  });

  // ─── sync operation ──────────────────────────────────────────────────────────
  test('bookmark: non-interactive run skips cleanly without opening a server', async () => {
    const result = await runService({ brandConfig: FULL_CONFIG });

    assert.strictEqual(result.status, 'success');
    assert.strictEqual(result.changes, undefined);
  });

  test('bookmark: dry-run plans the sync with its groups, without a server', async (t) => {
    const lines = captureConsole(t, ['log', 'warn', 'error']);
    const result = await runService({
      brandConfig: FULL_CONFIG,
      targets: [{ name: 'backend', target: 'backend' }],
      options: { dryRun: true },
    });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(ended(result), ['planned']);
    assert.deepStrictEqual(unsaid(result, lines), []);
    const printed = lines.join('\n');
    assert.deepStrictEqual(['Cloud', 'Firebase', 'Analytics', 'Search', 'Stripe', 'GitHub', 'Live'].filter((group) => !printed.includes(group)), [], printed);
  });

  test('bookmark: extension ack lands the sync as success', async (t) => {
    const port = await freePort();

    const running = syncOn(t, port);
    const { message, answer } = await extensionOn(t, port);
    answer({ success: true });

    assert.strictEqual(message.type, 'OMEGA_BOOKMARK_SYNC');
    assert.deepStrictEqual(message.brand, { id: 'fixture', name: 'Fixture Brand', url: 'https://fixture.example' });
    assert.deepStrictEqual(Object.keys(message.links), ['Search', 'GitHub', 'Live']);

    const result = await running;
    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(ended(result), ['made']);
  });

  test('bookmark: a sync the extension refuses fails the step with its error', async (t) => {
    captureConsole(t, ['log', 'warn', 'error']);
    const port = await freePort();

    const running = syncOn(t, port);
    const { answer } = await extensionOn(t, port);
    answer({ success: false, error: 'bookmarks API unavailable' });

    assertRefusedAlone(await running, 'sync', /bookmarks API unavailable/);
  });

  // The wait for the extension runs on a clock the case moves, so a sync nobody answers ends at once
  for (const [what, goOn] of [
    ['closes without an answer', ({ leave }) => leave()],
    ['never answers', (extension, t) => t.mock.timers.tick(60_000)],
  ]) {
    test(`bookmark: an extension that connects and ${what} fails the step`, async (t) => {
      captureConsole(t, ['log', 'warn', 'error']);
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const port = await freePort();

      const running = syncOn(t, port);
      goOn(await extensionOn(t, port), t);

      assertRefusedAlone(await running, 'sync', /did not answer|no answer|without an answer/);
    });
  }

  test('bookmark: no extension → warned after the connect timeout', async (t) => {
    const result = await syncOn(t, await freePort(), { OMEGA_EXTENSION_TIMEOUT: '150' });

    assert.strictEqual(result.status, 'warned');
    assert.strictEqual(result.failed, undefined);
    assert.deepStrictEqual(operationsOf(result.warned), ['sync']);
    assert.match(result.warned[0].reason, /not connected/);
  });

  test('bookmark: a port another run holds is a warning, and that run\'s sync goes on', async (t) => {
    const port = await freePort();
    const holder = syncOn(t, port);
    const { answer } = await extensionOn(t, port);

    const result = await syncOn(t, port);

    assert.strictEqual(result.status, 'warned');
    assert.strictEqual(result.failed, undefined);
    assert.deepStrictEqual(operationsOf(result.warned), ['sync']);
    answer({ success: true });
    assert.strictEqual((await holder).status, 'success');
  });
});
