/**
 * The `oauth-consent` step: the screen Google shows a person who signs in. Whose address it
 * names, the Internal audience that stops a run until a person changes it in the console or says
 * no, and the page of the logo and the links, which a run can only name.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { describe, test, mkTmp, ownEnv, applyEnv, captureConsole } = require('@omega.js/devkit/test');
const { stripVTControlCharacters } = require('node:util');
const jetpack = require('fs-jetpack');

const { googleScopes } = require('@omega.js/config');
const opener = require('@omega.js/devkit/open');
const { DOWN_ARROW } = require('@omega.js/devkit/test/prompt-streams');
const cloudService = require('../../../../src/services/cloud/index.js');
const ensureOAuthConsent = require('../../../../src/services/cloud/ensure/oauth-consent.js');
const { ended } = require('../../../lib/changes.js');
const {
  PROJECT, INTERNAL_BRAND, tmpRoot, brandConfig, fakeFirebase, clientAsking, handlerContext, runOnly, googleError, unavailable,
} = require('../../../lib/cloud-fixture.js');
const { makeBrandRoot, readConfigSource } = require('../../../lib/config-fixture.js');
const { openTtyPrompt } = require('../../../lib/interactive.js');

// Tests must never see real credentials from the shell environment
applyEnv({ GOOGLE_CLIENT_ID: undefined, GOOGLE_CLIENT_SECRET: undefined, CLOUDFLARE_TOKEN: undefined, OMEGA_EDGE_KEY: undefined });

const AUDIENCE_URL = `https://console.cloud.google.com/auth/audience?project=${PROJECT}`;
const BRANDING_URL = `https://console.cloud.google.com/auth/branding?project=${PROJECT}`;

// Writeback target for the Disable outcome (the tri-state opt-out lands here)
const AUDIENCE_CONFIG = `// Fixture Brand: consent audience opt-out target
{
  brand: { id: 'fixture-brand' },
  cloud: { config: { projectId: "fixture-proj" } }, // consentAudience lands beside it
}
`;

describe('cloud', () => {
  // ─── The support email must be OWNABLE by the caller ───────────────────────
  test('oauth-consent: defaults supportEmail to the AUTHORIZING user, never support@domain', async () => {
    const api = fakeFirebase({
      listBrands: [],
      getAuthenticatedEmail: 'owner@example.com',
      createBrand: (projectId, title, email) => ({ name: 'projects/123/brands/b9', applicationTitle: title, supportEmail: email }),
    });

    const result = await ensureOAuthConsent(handlerContext(brandConfig(), api));

    assert.deepStrictEqual(api.callsTo('createBrand')[0].args, [PROJECT, 'Fixture Brand', 'owner@example.com']);
    assert.strictEqual(result.state.oauthConsent.supportEmail, 'owner@example.com');
  });

  test('oauth-consent: config supportEmail (owned Google Group) wins; no email at all warns without mutating', async () => {
    const grp = fakeFirebase({
      listBrands: [],
      createBrand: (projectId, title, email) => ({ name: 'b', applicationTitle: title, supportEmail: email }),
    });
    await ensureOAuthConsent(handlerContext(brandConfig({ cloud: { supportEmail: 'team@groups.example.com' } }), grp));
    assert.deepStrictEqual(grp.callsTo('createBrand')[0].args, [PROJECT, 'Fixture Brand', 'team@groups.example.com']);
    assert.strictEqual(grp.callsTo('getAuthenticatedEmail').length, 0, 'config wins: no lookup');

    const none = fakeFirebase({ listBrands: [], getAuthenticatedEmail: null });
    const result = await ensureOAuthConsent(handlerContext(brandConfig(), none));
    assert.strictEqual(result.status, 'warned');
    assert.strictEqual(none.callsTo('createBrand').length, 0, 'never sends a doomed value');
  });

  test('oauth-consent: with no usable support email, the line names the full path of the sign-in in use', async (t) => {
    const lines = captureConsole(t);
    // Google answers every question with nothing: no screen yet, and no address for the signed-in account
    t.mock.method(global, 'fetch', async () => Response.json({}));
    const companyRoot = mkTmp('omega-cloud-company-');
    const signIn = path.join(companyRoot, '.omega', 'auth', 'google-tokens.json');
    jetpack.write(signIn, { access_token: 'company-token', refresh_token: 'r', expiry: Date.now() + 3_600_000, scopes: googleScopes() });
    const config = brandConfig();

    // The whole service, so its own Google client reads the file the line names
    await cloudService.run({
      brandId: 'fixture-brand', brandRoot: tmpRoot(), companyRoot, brandConfig: config,
      brand: { id: 'fixture-brand', config, targets: [] }, targets: [],
      operations: [{ name: 'oauth-consent', ensure: true }],
      options: { env: ownEnv({ GOOGLE_CLIENT_ID: 'x', GOOGLE_CLIENT_SECRET: 'y', OMEGA_NON_INTERACTIVE: '1' }) },
      serviceData: {},
    });

    const printed = stripVTControlCharacters(lines.join('\n'));
    assert.ok(printed.includes(`Re-auth to grant the email scope (delete ${signIn} and rerun), or set cloud.supportEmail to a Google Group you own`), printed);
  });

  // ─── An Internal audience is a manage-time STOPPER ─────────────────────────
  test('oauth-consent: an External audience is a ✓: nothing asks, nothing polls', async () => {
    const api = fakeFirebase({ listBrands: [{ ...INTERNAL_BRAND, orgInternalOnly: false }] });
    const tty = openTtyPrompt(); // interactive: a gate or a poll here would hang

    try {
      const result = await ensureOAuthConsent(handlerContext(brandConfig(), api));

      assert.strictEqual(result.state.oauthConsent.audience, 'External');
      assert.strictEqual(result.status, undefined, 'already External: a clean run');
      assert.strictEqual(api.callsTo('listBrands').length, 1, 'one read, no poll');
      assert.deepStrictEqual(api.mutations(), []);
    } finally {
      tty.close();
    }
  });

  test('oauth-consent: Internal + interactive STOPS: ENTER opens the console page and polls until it flips', async (t) => {
    // Google gives no API write for the audience: the human flips it in the
    // console and the ensure watches the brand read for it
    let reads = 0;
    const api = fakeFirebase({
      listBrands: () => (++reads === 1 ? [INTERNAL_BRAND] : [{ ...INTERNAL_BRAND, orgInternalOnly: false }]),
    });
    const opened = [];
    t.mock.method(opener, 'openExternal', async (url) => { opened.push(url); return true; });
    const tty = openTtyPrompt();

    try {
      const run = ensureOAuthConsent(handlerContext(brandConfig(), api));
      await tty.answer('Set up now?', '\r'); // Yes
      await tty.answer('Press Enter to open the consent audience page', '\r');
      const result = await run;

      assert.deepStrictEqual(opened, [AUDIENCE_URL]);
      assert.strictEqual(result.state.oauthConsent.audience, 'External');
      assert.strictEqual(result.status, undefined, 'the flip landed: nothing to warn about');
      assert.strictEqual(reads, 2, 'the initial read plus the poll re-read');
      assert.deepStrictEqual(api.mutations(), [], 'no write exists to attempt');
    } finally {
      tty.close();
    }
  });

  test('oauth-consent: a look at the audience Google does not answer never ends the wait, and the next one sees the flip', async (t) => {
    let looks = 0;
    const firebase = clientAsking(async () => {
      looks += 1;
      if (looks === 2) unavailable();
      return { brands: [{ ...INTERNAL_BRAND, orgInternalOnly: looks === 1 }] };
    });
    t.mock.method(opener, 'openExternal', async () => true);
    const tty = openTtyPrompt();

    try {
      const run = ensureOAuthConsent(handlerContext(brandConfig(), firebase));
      await tty.answer('Set up now?', '\r'); // Yes
      await tty.answer('Press Enter to open the consent audience page', '\r');
      await tty.answer('(enter)=check now, (s)=skip', '\r');
      const result = await run;

      assert.strictEqual(result.state.oauthConsent.audience, 'External');
      assert.strictEqual(looks, 3, 'the first read, the look that failed and the one after it');
    } finally {
      tty.close();
    }
  });

  test('oauth-consent: (s) at the audience poll = later, so Internal is warned with the reason', async (t) => {
    const api = fakeFirebase({ listBrands: [INTERNAL_BRAND] }); // never flips
    t.mock.method(opener, 'openExternal', async () => true);
    const tty = openTtyPrompt();

    try {
      const run = ensureOAuthConsent(handlerContext(brandConfig(), api));
      await tty.answer('Set up now?', '\r'); // Yes
      await tty.answer('Press Enter to open the consent audience page', '\r');
      await tty.answer('(enter)=check now, (s)=skip', 's');
      const result = await run;

      assert.strictEqual(result.status, 'warned');
      assert.match(result.reason, /consent audience is Internal.*finish it with npx omega manage --service=cloud$/);
      assert.strictEqual(result.state.oauthConsent.audience, 'Internal');
    } finally {
      tty.close();
    }
  });

  test('oauth-consent: Disable lands cloud.consentAudience: false and the next run never asks', async () => {
    const api = fakeFirebase({ listBrands: [INTERNAL_BRAND] });
    const brandRoot = makeBrandRoot(AUDIENCE_CONFIG);
    const config = brandConfig();
    const tty = openTtyPrompt();

    try {
      const run = ensureOAuthConsent(handlerContext(config, api, { brandRoot }));
      await tty.answer('Set up now?', `${DOWN_ARROW}${DOWN_ARROW}\r`); // Disable (stop prompting)
      const result = await run;

      assert.strictEqual(result.status, undefined, 'a deliberate opt-out is not a warning');
      assert.strictEqual(result.state.oauthConsent.audience, 'Internal');
      const written = readConfigSource(brandRoot);
      assert.ok(written.includes('consentAudience: false'), 'the opt-out lands in omega.json5');
      assert.ok(!written.includes('enabled: false'), 'the whole cloud service never dies with the audience step');
      assert.ok(written.includes('// consentAudience lands beside it'), 'the comment-preserving writeback');

      // The next run reads the recorded `false`: no gate, no poll; either
      // would hang on this still-open TTY
      const second = await ensureOAuthConsent(handlerContext(config, api, { brandRoot }));
      assert.strictEqual(second.status, undefined, 'a recorded opt-out is silent forever');
      assert.strictEqual(second.state.oauthConsent.audience, 'Internal');
    } finally {
      tty.close();
    }
  });

  test('oauth-consent: a non-interactive run warns with the console URL and never asks', async (t) => {
    const api = fakeFirebase({ listBrands: [INTERNAL_BRAND] });
    const lines = captureConsole(t);

    const result = await ensureOAuthConsent(handlerContext(brandConfig(), api));

    assert.strictEqual(result.status, 'warned');
    assert.match(result.reason, /consent audience is Internal/);
    assert.strictEqual(result.state.oauthConsent.audience, 'Internal');
    assert.ok(lines.join('\n').includes(AUDIENCE_URL), 'the console URL is printed');
    assert.strictEqual(api.callsTo('listBrands').length, 1, 'no poll without a TTY');
  });

  test('oauth-consent: a brand that sends nobody to Google, to sign in or to connect an account, keeps an Internal audience, and nothing asks', async (t) => {
    const api = fakeFirebase({ listBrands: [INTERNAL_BRAND] });
    const lines = captureConsole(t);
    const tty = openTtyPrompt(); // interactive: a gate or a poll here would hang
    t.after(() => tty.close());

    const result = await ensureOAuthConsent(handlerContext({
      ...brandConfig(), auth: { providers: { google: false } }, connections: { google: { enabled: false } },
    }, api));

    assert.strictEqual(result.status, undefined);
    assert.strictEqual(result.state.oauthConsent.audience, 'Internal');
    assert.ok(!lines.join('\n').includes(AUDIENCE_URL), 'and nobody is sent to the console');
    assert.strictEqual(api.callsTo('listBrands').length, 1);
  });

  test('oauth-consent: with Google sign-in off, one website that lets people connect a Google account is enough to need an External one', async (t) => {
    captureConsole(t);
    const config = { ...brandConfig(), auth: { providers: { google: false } } };
    config.targets.web.connections = { google: { enabled: true } };

    const result = await ensureOAuthConsent(handlerContext(config, fakeFirebase({ listBrands: [INTERNAL_BRAND] })));

    assert.strictEqual(result.status, 'warned');
  });

  test('oauth-consent: a dry run plans the stopper without asking or writing', async () => {
    const api = fakeFirebase({ listBrands: [INTERNAL_BRAND] });

    const result = await ensureOAuthConsent(handlerContext(brandConfig(), api, { options: { dryRun: true } }));

    assert.deepStrictEqual(api.mutations(), []);
    assert.strictEqual(result.status, undefined, 'a dry run plans, it never warns');
    assert.strictEqual(result.state.oauthConsent.audience, 'Internal');
  });

  test('oauth-consent: a CREATED screen is born Internal: the audience goes through the same stopper', async () => {
    // Google creates API-made brands Internal, always: the create path reads
    // the returned brand and stops on it like any other
    const api = fakeFirebase({
      listBrands: [],
      getAuthenticatedEmail: 'owner@example.com',
      createBrand: (projectId, title, email) => ({ name: 'projects/123/brands/b9', applicationTitle: title, supportEmail: email, orgInternalOnly: true }),
    });

    const result = await ensureOAuthConsent(handlerContext(brandConfig(), api));

    assert.strictEqual(result.status, 'warned');
    assert.match(result.reason, /consent audience is Internal/);
    assert.strictEqual(result.state.oauthConsent.audience, 'Internal');
  });

  test("oauth-consent: an 'already exists' create re-reads the screen and reports it", async () => {
    // The list lagged (or a concurrent run won): the screen still gets its
    // audience read and reported, instead of a run that says nothing
    let listed = 0;
    const api = fakeFirebase({
      listBrands: () => (listed++ === 0 ? [] : [{ ...INTERNAL_BRAND, orgInternalOnly: false }]),
      getAuthenticatedEmail: 'owner@example.com',
      createBrand: () => { throw googleError('Requested entity already exists', 'ALREADY_EXISTS'); },
    });
    const context = handlerContext(brandConfig(), api);

    const result = await ensureOAuthConsent(context);

    assert.deepStrictEqual(ended(context), ['made']);
    assert.strictEqual(result.state.oauthConsent.audience, 'External');
    assert.strictEqual(result.state.oauthConsent.supportEmail, INTERNAL_BRAND.supportEmail);
  });

  test('oauth-consent: an org-less project is a warning that names the cause, and no failure', async (t) => {
    // Brand creation is org-only: an org-less project answers 400 "Project
    // must belong to an organization"
    const api = fakeFirebase({
      listBrands: [],
      getAuthenticatedEmail: 'owner@example.com',
      createBrand: () => { throw googleError('Project must belong to an organization.', 'INVALID_ARGUMENT'); },
    });
    const lines = captureConsole(t, ['log', 'warn', 'error']);

    const result = await runOnly('oauth-consent', api);

    const printed = lines.join('\n');
    assert.strictEqual(result.status, 'warned');
    assert.strictEqual(result.failed, undefined);
    assert.match(result.warned[0].reason, /belongs to no organization/);
    assert.match(printed, /belongs to no organization/);
    assert.doesNotMatch(printed, /Could not create/, 'a known cause never reads as a failure');
  });

  // ─── The branding page is a NAMED manual step ──────────────────────────────
  test('oauth-consent: the walk NAMES the console branding page: Google gives no API for it', async (t) => {
    // The logo, the home/privacy/terms links and the authorized domains live on
    // a page with no API, so the run cannot reconcile them: it names the page
    // and says what is safe to change right now.
    const lines = captureConsole(t);

    const existing = fakeFirebase({ listBrands: [{ ...INTERNAL_BRAND, orgInternalOnly: false }] });
    const result = await ensureOAuthConsent(handlerContext(brandConfig(), existing));

    const printed = lines.splice(0).join('\n');
    assert.strictEqual(result.status, undefined, 'naming a manual step never warns or fails the run');
    assert.ok(printed.includes(BRANDING_URL), `the branding page URL is named, got:\n${printed}`);
    assert.match(printed, /safe anytime/, 'the one-line checklist says links + authorized domains are safe anytime');
    assert.match(printed, /verification review/i, 'and that a logo upload starts the verification review');
    assert.deepStrictEqual(existing.mutations(), [], 'naming a page mutates nothing');

    // The freshly CREATED screen gets the same naming: a new project is
    // exactly where the branding page has never been touched
    const created = fakeFirebase({
      listBrands: [],
      getAuthenticatedEmail: 'owner@example.com',
      createBrand: (projectId, title, email) => ({ name: 'projects/123/brands/b9', applicationTitle: title, supportEmail: email }),
    });
    await ensureOAuthConsent(handlerContext(brandConfig(), created));

    assert.ok(lines.join('\n').includes(BRANDING_URL), 'the created screen names the branding page too');
  });
});
