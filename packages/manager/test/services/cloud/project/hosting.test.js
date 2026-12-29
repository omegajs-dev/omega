/**
 * The `hosting` step: the API's own domain on Firebase and its records at Cloudflare. Which
 * records ride Cloudflare's proxy, which a certificate must cover, what a new domain writes, and
 * the wait until Firebase has verified it.
 */
const assert = require('node:assert/strict');
const { describe, test, applyEnv } = require('@omega.js/devkit/test');
const { waitForOutput } = require('@omega.js/devkit/test/prompt-streams');

const { assertRefusedAlone } = require('../../../lib/changes.js');
const {
  DOMAIN, PROJECT, stagedRoot, brandConfig, fakeFirebase, fakeCf, convergedResponses, handlerContext, runOnly, throughWaits,
} = require('../../../lib/cloud-fixture.js');
const { apiError, forbidden } = require('../../../lib/edge-fixture.js');
const { openTtyPrompt } = require('../../../lib/interactive.js');

// Tests must never see real credentials from the shell environment
applyEnv({ GOOGLE_CLIENT_ID: undefined, GOOGLE_CLIENT_SECRET: undefined, CLOUDFLARE_TOKEN: undefined, OMEGA_EDGE_KEY: undefined });

// ─── Hosting: TLS coverage → proxy eligibility ────────────────

/** What a read may end on that says nothing about the zone. */
const NO_ANSWER = {
  429: apiError([{ code: 971, message: 'Please wait and consider throttling your request speed' }], 429),
  500: apiError([{ code: 10001, message: 'Internal server error' }], 500),
  nothing: new TypeError('fetch failed'),
};

/** Direct-handler context for a subdomain project (api.play.{DOMAIN}). */
function deepProjectContext(firebase, cloudflare) {
  return {
    firebaseApi: firebase,
    cloudflareApi: cloudflare,
    brandConfig: {},
    brand: {},
    projectId: PROJECT,
    domain: `play.${DOMAIN}`,
    apexDomain: DOMAIN,
    isSubdomainProject: true,
    options: {},
    serviceData: {},
    changes: [],
  };
}

/** Firebase fake for a project whose api domain is already verified. */
function verifiedDomainFirebase() {
  return fakeFirebase({
    listHostingSites: [{ name: `projects/${PROJECT}/sites/${PROJECT}` }],
    checkDomainStatus: { exists: true, verified: true },
  });
}

describe('cloud', () => {
  test('hosting: deep subdomain-project api domain comes back to DNS-only (Universal SSL limit)', async () => {
    const handler = require('../../../../src/services/cloud/ensure/hosting.js');

    // Universal SSL: apex + one label ride the proxy, deeper never does
    assert.strictEqual(handler.universalSslCovers(DOMAIN, DOMAIN), true);
    assert.strictEqual(handler.universalSslCovers(`api.${DOMAIN}`, DOMAIN), true);
    assert.strictEqual(handler.universalSslCovers(`api.play.${DOMAIN}`, DOMAIN), false);

    // Certificate-host matching: a TLS wildcard spans exactly ONE label
    assert.strictEqual(handler.certHostMatches(`api.play.${DOMAIN}`, `api.play.${DOMAIN}`), true);
    assert.strictEqual(handler.certHostMatches(`*.play.${DOMAIN}`, `api.play.${DOMAIN}`), true);
    assert.strictEqual(handler.certHostMatches(`*.${DOMAIN}`, `api.play.${DOMAIN}`), false);
    assert.strictEqual(handler.certHostMatches(DOMAIN, `api.${DOMAIN}`), false);

    // Live-found shape (api.playground.omegajs.dev on a free zone): verified
    // domain, CNAME proxied:true from the pre-fix run → must be PATCHed down
    // to DNS-only so Firebase can serve the certificate.
    const cf = fakeCf({
      records: [{ id: 'c9', type: 'CNAME', name: `api.play.${DOMAIN}`, content: `${PROJECT}.web.app`, proxied: true }],
    });

    const result = await handler(deepProjectContext(verifiedDomainFirebase(), cf));

    assert.strictEqual(result.state.hosting.domains[0].status, 'verified');
    const patch = cf.mutations().find((c) => c.method === 'PATCH');
    assert.ok(patch, 'expected the proxied CNAME to be PATCHed');
    assert.strictEqual(patch.body.proxied, false);
  });

  test('hosting: deep api domain rides the proxy when the zone has Total TLS', async () => {
    const handler = require('../../../../src/services/cloud/ensure/hosting.js');

    // Converged DNS-only from a free-era run; the zone since gained Total TLS,
    // which mints a certificate for every proxied hostname → PATCH up.
    const cf = fakeCf({
      totalTls: { enabled: true, certificate_authority: 'lets_encrypt' },
      records: [{ id: 'c9', type: 'CNAME', name: `api.play.${DOMAIN}`, content: `${PROJECT}.web.app`, proxied: false }],
    });

    const result = await handler(deepProjectContext(verifiedDomainFirebase(), cf));

    assert.strictEqual(result.state.hosting.domains[0].status, 'verified');
    const patch = cf.mutations().find((c) => c.method === 'PATCH');
    assert.ok(patch, 'expected the DNS-only CNAME to be PATCHed up to proxied');
    assert.strictEqual(patch.body.proxied, true);
  });

  test('hosting: deep api domain rides the proxy only once a covering cert pack is ACTIVE', async () => {
    const handler = require('../../../../src/services/cloud/ensure/hosting.js');
    const universalPack = { type: 'universal', status: 'active', hosts: [DOMAIN, `*.${DOMAIN}`] };
    const deepPack = (status) => ({ type: 'advanced', status, hosts: [`*.play.${DOMAIN}`] });

    // Pending validation → not covered yet → CNAME created DNS-only
    const pendingCf = fakeCf({ certPacks: [universalPack, deepPack('pending_validation')] });
    await handler(deepProjectContext(verifiedDomainFirebase(), pendingCf));
    const pendingPost = pendingCf.mutations().find((c) => c.method === 'POST');
    assert.strictEqual(pendingPost.body.proxied, false);

    // Active → covered → CNAME created proxied
    const activeCf = fakeCf({ certPacks: [universalPack, deepPack('active')] });
    await handler(deepProjectContext(verifiedDomainFirebase(), activeCf));
    const activePost = activeCf.mutations().find((c) => c.method === 'POST');
    assert.strictEqual(activePost.body.proxied, true);
  });

  test('hosting: with both TLS-coverage reads refused, a deep api domain with no record yet gets a DNS-only one', async () => {
    const handler = require('../../../../src/services/cloud/ensure/hosting.js');
    // `fakeCf` refuses Total TLS by itself, as a free zone does
    const cf = fakeCf({ certPacks: apiError([{ code: 9109, message: 'Unauthorized to access requested resource' }], 403) });

    const result = await handler(deepProjectContext(verifiedDomainFirebase(), cf));

    assert.strictEqual(result.state.hosting.domains[0].status, 'verified');
    const post = cf.mutations().find((c) => c.method === 'POST');
    assert.strictEqual(post.body.proxied, false);
  });

  for (const [what, read] of Object.entries({ 'Total TLS': 'totalTls', 'the certificate packs': 'certPacks' })) {
    for (const [answer, error] of Object.entries(NO_ANSWER)) {
      test(`hosting: the read of ${what} answered with ${answer} stops the step, and the proxied record of a deep api domain stays as it is`, async () => {
        const handler = require('../../../../src/services/cloud/ensure/hosting.js');
        const cf = fakeCf({
          [read]: error,
          records: [{ id: 'c9', type: 'CNAME', name: `api.play.${DOMAIN}`, content: `${PROJECT}.web.app`, proxied: true }],
        });

        await assert.rejects(handler(deepProjectContext(verifiedDomainFirebase(), cf)), { message: error.message });
        assert.deepStrictEqual(cf.mutations(), []);
      });
    }
  }

  test('hosting: no Cloudflare client, verified domain reports without DNS writes', async () => {
    const handler = require('../../../../src/services/cloud/ensure/hosting.js');

    const result = await handler(deepProjectContext(verifiedDomainFirebase(), null));

    assert.strictEqual(result.state.hosting.domains[0].status, 'verified');
  });

  // ─── Hosting (one-pass converge) ─────────────────────────────────────────────
  test('hosting: missing domain is created, ownership TXT + unproxied CNAME written, warned pending once the wait is over', async (t) => {
    let created = false;
    const api = fakeFirebase({
      ...convergedResponses(),
      checkDomainStatus: () => (created
        ? {
          exists: true,
          verified: false,
          ownershipState: 'OWNERSHIP_PENDING',
          hostState: 'HOST_UNHOSTED',
          requiredDnsUpdates: [{
            domainName: `api.${DOMAIN}`,
            desired: { records: [
              { type: 'TXT', rdata: `hosting-site=${PROJECT}` },
              { type: 'A', rdata: '199.36.158.100' }, // must be skipped
            ] },
          }],
        }
        : { verified: false, exists: false }),
      createCustomDomain: () => { created = true; return {}; },
    });
    const cf = fakeCf();

    const result = await throughWaits(t, () => runOnly('hosting', api, { cloudflare: cf }));

    assert.strictEqual(result.status, 'warned');
    assert.match(result.warned[0].reason, /finish it with npx omega manage --service=cloud$/);
    assert.strictEqual(result.state.hosting.domains[0].status, 'pending');
    assert.strictEqual(api.callsTo('createCustomDomain').length, 1);

    const writes = cf.mutations();
    const txt = writes.find((w) => w.body?.type === 'TXT');
    const cname = writes.find((w) => w.body?.type === 'CNAME');
    assert.strictEqual(txt.body.content, `hosting-site=${PROJECT}`);
    assert.strictEqual(cname.body.content, `${PROJECT}.web.app`);
    assert.strictEqual(cname.body.proxied, false); // unproxied until verified
    assert.ok(!writes.some((w) => w.body?.type === 'A')); // A records skipped
  });

  // The web INSTANCE is the subdomain and every instance shares ONE backend, so
  // the default site ensures api.<domain> and nothing per instance.
  test('hosting: a multi-instance brand still ensures api.<domain> alone', async () => {
    const handler = require('../../../../src/services/cloud/ensure/hosting.js');
    const api = fakeFirebase(convergedResponses());
    const config = brandConfig();
    config.targets.web = [{ id: 'main' }, { id: 'admin' }, { id: 'cdn' }];

    const result = await handler(handlerContext(config, api));

    assert.deepStrictEqual(result.state.hosting.domains, [{ domain: `api.${DOMAIN}`, status: 'verified' }]);

    // A config still carrying `brand.subdomains` adds no domain: nothing reads it
    const stale = brandConfig();
    stale.brand.subdomains = ['admin', 'cdn'];
    const staleResult = await handler(handlerContext(stale, fakeFirebase(convergedResponses())));
    assert.deepStrictEqual(staleResult.state.hosting.domains, [{ domain: `api.${DOMAIN}`, status: 'verified' }]);
  });

  test('hosting: cloud.apiSubdomain = false skips without touching anything', async () => {
    const handler = require('../../../../src/services/cloud/ensure/hosting.js');
    const api = fakeFirebase({});
    const config = brandConfig({ cloud: { apiSubdomain: false } });

    await handler(handlerContext(config, api));

    assert.strictEqual(api.calls.length, 0);
  });

  // ─── Hosting: interactive verification poll ──────────────────────────────────
  test('hosting: a refused record ends the wait before it starts, since Firebase can never see what Cloudflare refused', async () => {
    const api = fakeFirebase({
      ...convergedResponses(),
      checkDomainStatus: {
        verified: false, exists: true, ownershipState: 'OWNERSHIP_PENDING', hostState: 'HOST_UNHOSTED',
        requiredDnsUpdates: [{ domainName: `api.${DOMAIN}`, desired: { records: [{ type: 'TXT', rdata: `hosting-site=${PROJECT}` }] } }],
      },
    });
    const tty = openTtyPrompt();

    try {
      const run = runOnly('hosting', api, { brandRoot: stagedRoot('{ cloud: { shared: false } }'), cloudflare: fakeCf({ refuse: forbidden }) });
      // A wait renders before the run could settle, so whichever comes first says whether it waited
      const waited = await Promise.race([run.then(() => false), waitForOutput(tty.streams, 'check now').then(() => true)]);
      if (waited) await tty.answer('check now', 's'); // release it, then fail

      assertRefusedAlone(await run, 'hosting', /Authentication error/);
      assert.strictEqual(waited, false);
    } finally {
      tty.close();
    }
  });

  test('hosting: interactive run polls until verified, writing the mid-poll ACME record and proxying the CNAME', async () => {
    const handler = require('../../../../src/services/cloud/ensure/hosting.js');
    const OWNERSHIP = { type: 'TXT', rdata: `hosting-site=${PROJECT}` };
    const ACME = { type: 'TXT', rdata: 'acme-validation-token' };
    const updates = (records, domainName = `api.${DOMAIN}`) => [{ domainName, desired: { records } }];

    // missing → created-pending (1 required record) → still-pending with the
    // ACME challenge added (2 records, must be written mid-poll) → verified
    let checks = 0;
    const api = fakeFirebase({
      ...convergedResponses(),
      createCustomDomain: {},
      checkDomainStatus: () => {
        checks++;
        if (checks === 1) return { verified: false, exists: false };
        if (checks === 2) return { verified: false, exists: true, ownershipState: 'OWNERSHIP_PENDING', hostState: 'HOST_UNHOSTED', requiredDnsUpdates: updates([OWNERSHIP]) };
        if (checks === 3) return { verified: false, exists: true, ownershipState: 'OWNERSHIP_ACTIVE', hostState: 'HOST_UNHOSTED', requiredDnsUpdates: [...updates([OWNERSHIP]), ...updates([ACME], `_acme-challenge.api.${DOMAIN}`)] };
        return { verified: true };
      },
    });
    const cf = fakeCf();
    const tty = openTtyPrompt();

    try {
      const run = handler(handlerContext(brandConfig(), api, { cloudflareApi: cf }));
      // ENTER = "check now": keep nudging so the poll never waits an interval
      await tty.answer('check now', '\r');
      const nudge = setInterval(() => { tty.answer('check now', '\r').catch(() => {}); }, 80);
      let result;
      try {
        result = await run;
      } finally {
        clearInterval(nudge);
      }

      assert.notStrictEqual(result.status, 'warned');
      assert.strictEqual(result.state.hosting.domains[0].status, 'verified');
      assert.ok(checks >= 4);

      const writes = cf.mutations();
      assert.ok(writes.some((w) => w.body?.content === ACME.rdata)); // ACME TXT written mid-poll
      assert.ok(writes.some((w) => w.body?.type === 'CNAME' && w.body?.proxied === true)); // proxied after verify
    } finally {
      tty.close();
    }
  });
});
