/**
 * The one wait for a brand's Cloudflare zone, over the services that need it: `edge`, `domain`,
 * `cloud` and `search` run in the walk's own order, over one stand-in for the outside world where
 * nothing works before Cloudflare calls the zone active. `domain` waits for it, and every later
 * step goes on with an active zone or steps aside. Each wait runs on the case's own clock.
 */
const assert = require('node:assert/strict');
const { describe, test, applyEnv, captureConsole } = require('@omega.js/devkit/test');

const { OPERATIONS, SERVICE_ORDER, DEFAULTS } = require('../../../src/config.js');
const { DNS_LIMIT_MS } = require('../../../src/lib/write-when-ready.js');
const {
  DOMAIN, PROJECT, brandConfig: cloudBrand, fakeFirebase, convergedResponses, googleError, atThirdLook, throughWaits,
} = require('../../lib/cloud-fixture.js');
const { makeBrandRoot } = require('../../lib/config-fixture.js');
const { ROUTING, brandConfig: edgeBrand, fakeApi, dnsZone } = require('../../lib/edge-fixture.js');

// Tests must never see real credentials from the shell environment
applyEnv({
  CLOUDFLARE_TOKEN: undefined, SENDGRID_API_KEY: undefined, NAMECHEAP_USERNAME: undefined, NAMECHEAP_API_KEY: undefined,
  GOOGLE_CLIENT_ID: undefined, GOOGLE_CLIENT_SECRET: undefined,
});

const NAMESERVERS = ['abe.ns.cloudflare.com', 'rita.ns.cloudflare.com'];
const CHECK = '/zones/zone-1/activation_check';

// The steps of the walk that need the zone, whichever service each is in
const STEPS = ['dns-records', 'nameservers', 'email-routing', 'hosting', 'property'];
const SERVICES = SERVICE_ORDER.filter((service) => ['edge', 'domain', 'cloud', 'search'].includes(service));

// What Firebase answers of the API's address before it has seen its records, and after
const API_PENDING = {
  verified: false, exists: true, ownershipState: 'OWNERSHIP_PENDING', hostState: 'HOST_UNHOSTED',
  requiredDnsUpdates: [{ domainName: `api.${DOMAIN}`, desired: { records: [{ type: 'TXT', rdata: `hosting-site=${PROJECT}` }] } }],
};
const API_VERIFIED = { exists: true, verified: true };

const notSpreadYet = () => { throw googleError('The necessary verification token could not be found on your site.', 400); };

/**
 * A domain that was bought a moment ago and all that has to know it. Cloudflare calls its zone
 * active at look `activeAtLook` after its nameservers stand at the registrar. From then on each of
 * the others is content at its own third look, and before then never.
 *
 * @param {object} [options]
 * @param {number} [options.activeAtLook] - Never, by default
 * @param {boolean} [options.linkIsKnown] - Whether SendGrid holds the brand's link address, not confirmed yet
 * @returns {object} The clients to hand each service, by the name it takes them under
 */
function outsideWorld({ activeAtLook = Infinity, linkIsKnown = false } = {}) {
  let registrarHolds = ['dns1.registrar-servers.com'];
  let looks = 0;
  const pointsHere = () => registrarHolds.includes(NAMESERVERS[0]);
  const isActive = () => looks >= activeAtLook;

  const cloudflareApi = fakeApi({ responses: dnsZone([]).responses });
  cloudflareApi.getZoneByName = async (name) => {
    if (pointsHere()) looks += 1;
    return { id: 'zone-1', name, status: isActive() ? 'active' : 'pending', name_servers: NAMESERVERS };
  };
  // Mail routing comes on for an active zone alone
  let routed = false;
  Object.assign(cloudflareApi.responses, {
    [`PUT ${CHECK}`]: { id: 'zone-1' },
    [`GET ${ROUTING}`]: () => ({ enabled: routed, status: routed ? 'ready' : 'unconfigured' }),
    [`POST ${ROUTING}/enable`]: () => {
      routed = isActive();
      return { enabled: routed };
    },
    [`GET ${ROUTING}/rules`]: [],
    [`GET ${ROUTING}/rules/catch_all`]: { enabled: false },
    [`POST ${ROUTING}/rules`]: {},
  });

  const firebaseLook = atThirdLook(() => {}, () => true);
  const googleLook = atThirdLook(notSpreadYet);
  const calls = { verifySite: 0 };

  return {
    calls,
    cloudflareApi,
    registrarApi: {
      getDns: async () => ({ usingCustom: true, nameservers: registrarHolds }),
      setCustomNameservers: async (sld, tld, nameservers) => { registrarHolds = nameservers; },
    },
    firebaseApi: fakeFirebase({
      ...convergedResponses(),
      checkDomainStatus: () => (isActive() && firebaseLook() ? API_VERIFIED : API_PENDING),
    }),
    searchConsoleApi: {
      listSites: async () => [],
      getVerificationToken: async () => ({ token: 'google-site-verification=fixtureTokenValue123' }),
      verifySite: async () => {
        calls.verifySite += 1;
        return isActive() ? googleLook() : notSpreadYet();
      },
      addSite: async () => ({}),
    },
    ...(linkIsKnown && {
      sendgridApi: {
        getAuthenticatedDomains: async () => [{ domain: DOMAIN, dns: { mail_cname: { data: 'u123.wl001.sendgrid.net' } } }],
        getBrandedLinks: async () => [{
          id: 333,
          domain: DOMAIN,
          subdomain: 'emailurl',
          valid: false,
          dns: { domain_cname: { host: `emailurl.${DOMAIN}`, data: 'sendgrid.net' }, owner_cname: { host: `123.${DOMAIN}`, data: 'sendgrid.net' } },
        }],
      },
    }),
  };
}

/**
 * One walk of a new brand whose mail Cloudflare routes, its registrar as named.
 *
 * @param {import('node:test').TestContext} t - The case
 * @param {object} world - From outsideWorld()
 * @param {{ registrar?: string }} [options] - The registrar in its config, one with an API by default
 * @returns {Promise<{ results: object, waited: number }>} Each service's result, and how long the walk waited in all
 */
async function walk(t, world, { registrar = 'namecheap' } = {}) {
  captureConsole(t, ['log', 'warn', 'error']);
  const brandConfig = {
    ...cloudBrand(),
    edge: edgeBrand().edge,
    domain: {
      ...structuredClone(DEFAULTS.domain),
      providers: { [registrar]: {} },
      email: { providers: { cloudflare: {} }, forwarding: [{ from: 'support', to: 'help@corp.test' }] },
    },
    search: structuredClone(DEFAULTS.search),
  };
  // One loaded brand for the whole walk, as `omega manage` has it
  const brand = { id: 'fixture-brand', config: brandConfig, enabledTargets: ['web', 'backend'], targets: [] };
  const brandRoot = makeBrandRoot(`{ brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://${DOMAIN}' }, cloud: { shared: false } }`);

  const results = {};
  const waits = [];
  await throughWaits(t, async () => {
    for (const name of SERVICES) {
      results[name] = await require(`../../../src/services/${name}/index.js`).run({
        ...world,
        brandId: brand.id,
        brandRoot,
        brandConfig,
        brand,
        targets: [],
        operations: OPERATIONS[name].filter((operation) => STEPS.includes(operation.name)),
        options: {},
        serviceData: {},
      });
    }
  }, waits);

  return { results, waited: waits.reduce((sum, ms) => sum + ms, 0) };
}

/** What a walk left undone: per step the command its reason ends with. */
const leftOver = (results) => Object.fromEntries(Object.values(results)
  .flatMap(({ warned = [] }) => warned)
  .map(({ operation, reason }) => [operation, reason.match(/finish it with (npx omega manage --service=\w+)$/)?.[1] ?? reason]));

// The later steps of a brand whose zone is not active, each with the one command that does it once it is
const EACH_ITS_COMMAND = {
  'dns-records': 'npx omega manage --service=edge',
  nameservers: 'npx omega manage --service=domain',
  'email-routing': 'npx omega manage --service=domain',
  hosting: 'npx omega manage --service=cloud',
  property: 'npx omega manage --service=search',
};

describe('the wait for the zone', () => {
  test('nameservers this run set, and a zone that is active at the third look: the API\'s address, the domain\'s proof and email routing end well in the same run', async (t) => {
    const world = outsideWorld({ activeAtLook: 3 });

    const { results } = await walk(t, world);

    assert.deepStrictEqual(leftOver(results), {});
    assert.deepStrictEqual(Object.values(results).map(({ status }) => status), SERVICES.map(() => 'success'));
    assert.deepStrictEqual(results.cloud.state.hosting.domains, [{ domain: `api.${DOMAIN}`, status: 'verified' }]);
    assert.strictEqual(results.search.state.propertyUrl, `sc-domain:${DOMAIN}`);
    assert.ok(world.cloudflareApi.call('POST', `${ROUTING}/rules`), 'the mail is forwarded');
    assert.strictEqual(world.cloudflareApi.calls.filter(({ endpoint }) => endpoint === CHECK).length, 1, 'Cloudflare is asked to look once');
  });

  test('a pending zone whose nameservers nobody set: with no terminal nothing waits, and each step names its command', async (t) => {
    const world = outsideWorld({ linkIsKnown: true });

    const { results, waited } = await walk(t, world, { registrar: 'squarespace' });

    assert.strictEqual(waited, 0);
    assert.deepStrictEqual(leftOver(results), EACH_ITS_COMMAND);
    assert.strictEqual(world.calls.verifySite, 1, 'Google was asked once');
    assert.strictEqual(world.cloudflareApi.call('PUT', CHECK), undefined);
  });

  test('a zone that stays pending is waited for once, up to the limit, and no later step waits again', async (t) => {
    const { results, waited } = await walk(t, outsideWorld({ linkIsKnown: true }));

    assert.strictEqual(waited, DNS_LIMIT_MS);
    assert.deepStrictEqual(leftOver(results), EACH_ITS_COMMAND);
  });
});
