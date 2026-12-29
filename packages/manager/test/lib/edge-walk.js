/**
 * The orders of `omega manage` and `omega deploy` around a brand's edge key, walked on the real
 * steps: the zone is kept in memory, its rule marks a request only while the DNS record of the API
 * is behind Cloudflare, and a server on this machine is the live backend. So a case can ask what a
 * visitor gets after each step.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ownEnv } = require('@omega.js/devkit/test');
const { envFileValues } = require('@omega.js/config');

const { DEFAULTS, OPERATIONS } = require('../../src/config.js');
const cloud = require('../../src/services/cloud/index.js');
const edge = require('../../src/services/edge/index.js');
const { fakeFirebase, convergedResponses } = require('./cloud-fixture.js');
const { makeBrandRoot } = require('./config-fixture.js');
const { DOMAIN, ZONE, brandConfig, fakeApi, dnsZone, requestRules, forbidden } = require('./edge-fixture.js');
const { liveSite, throughCloudflare } = require('./live-site.js');

const PROJECT = 'fixture-live';
// The health route at the address Google gives the brand's function
const DIRECT = `https://us-central1-${PROJECT}.cloudfunctions.net/omega_api/omega/health`;

const SERVICES = { edge, cloud };
// The steps that have to do with the key
const STEPS = { edge: ['rules-request-headers'], cloud: ['hosting', 'edge-key'] };

/** The rule of one API host with this key, as the step writes it. */
const ruleOf = (host, key) => ({
  description: `omega: key of ${host}`,
  expression: `(http.host eq "${host}")`,
  action: 'rewrite',
  action_parameters: {
    headers: {
      'omega-edge-key': { operation: 'set', value: key },
      'omega-visitor-ip': { operation: 'set', expression: 'to_string(ip.src)' },
    },
  },
  enabled: true,
});

/** The DNS record of a brand's API, behind Cloudflare or DNS alone. */
const apiRecord = (domain, proxied) => ({ id: 'r1', type: 'CNAME', name: `api.${domain}`, content: `${PROJECT}.web.app`, proxied });

/** What `fetch` throws for a host with no DNS record, whose lookup would leave this machine. */
async function nobodyThere(url) {
  const cause = Object.assign(new Error(`getaddrinfo ENOTFOUND ${new URL(url).host}`), { code: 'ENOTFOUND' });
  throw new TypeError('fetch failed', { cause });
}

/** What a backend that holds a key answers a request that brings none of its own, the tag of the request behind its words. */
const turnedAway = (host) => ({ status: 403, body: `Not at this address: call https://${host} (omega_api/made-up-id)` });

const healthy = (edgeKey) => ({ status: 200, body: { status: 'healthy', edgeKey } });

/** A live backend that was deployed with this line of keys: its answer to a request, by the key it brought. */
const backendWith = (line) => (brought, host) => {
  if (!line) return healthy('none');
  return line.split(',').includes(brought) ? healthy('valid') : turnedAway(host);
};

/** One older than the edge key, which says nothing of it. */
const olderBackend = () => healthy(undefined);

/**
 * One brand with a backend on a live project, its zone and what is live.
 * @param {object} [options] - `domain`; `key`, the line its `.env` holds; `live`, its live backend (`backendWith`,
 *   `olderBackend`), none by default, and `direct`, another answer at the function's own address; `proxied`, whether
 *   its API's DNS record is behind Cloudflare, unset for no record; `sent`, the key its rule sends; `zone`, more of
 *   the zone's fields, such as `paused`; `certificate`, whether one reaches a name deeper than the zone's own, `null`
 *   for a token that may not ask; `cloud` and `edge`, more of its config; `token`, for Cloudflare; and `dryRun`
 * @returns {Promise<object>} `walk(services)`, one `omega manage`, whole or of the named services, which answers its
 *   warnings and what a missing permission failed; `deploy()`; `visitor()`, the status a visitor gets; `setKey(line)`,
 *   `key()` and `envFile()`, the `.env`; `sent()`, the key the rule sends now; `rules()`, what the zone holds; and
 *   `api`, the calls to Cloudflare
 */
async function edgeWalk(t, {
  domain = DOMAIN, key, live = () => 404, direct, proxied, sent, zone: ownZone, certificate = false, cloud: ownCloud, edge: ownEdge, token = true, dryRun = false,
} = {}) {
  const zone = { ...ZONE, ...ownZone };
  const host = `api.${domain}`;
  const health = `https://${host}/omega/health`;
  const config = brandConfig(`https://${domain}`);
  config.targets.backend = { type: 'backend' };
  config.cloud = { ...structuredClone(DEFAULTS.cloud), provider: 'firebase', config: { projectId: PROJECT }, ...ownCloud };
  config.edge = ownEdge ?? config.edge;

  const brandRoot = makeBrandRoot(`{ brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://${domain}' } }\n`);
  const file = path.join(brandRoot, '.env');
  const envFile = () => fs.readFileSync(file, 'utf8');
  const setKey = (line) => fs.writeFileSync(file, `OMEGA_ADMIN_KEY="made-up-admin-key"\n${line ? `OMEGA_EDGE_KEY="${line}"\n` : ''}`);
  const heldKey = () => envFileValues(envFile()).OMEGA_EDGE_KEY;
  setKey(key);

  const dns = dnsZone(proxied === undefined ? [] : [apiRecord(domain, proxied)]);
  const { rules, responses } = requestRules(sent ? [{ ...ruleOf(host, sent), id: 'ours-1' }] : null);
  const sentKey = () => rules()?.find(({ description }) => description === `omega: key of ${host}`)?.action_parameters.headers['omega-edge-key'].value;
  // The answers of the records grow as records are made, so the others are laid on that one object
  const api = fakeApi({
    zones: [zone],
    responses: Object.assign(dns.responses, responses, {
      'GET /zones/zone-1/acm/total_tls': certificate === null ? forbidden : { enabled: certificate },
      'GET /zones/zone-1/ssl/certificate_packs': certificate === null ? forbidden : [],
    }),
  });

  let backend = live;
  const answer = ({ headers }) => backend(headers['omega-edge-key'], host);
  const site = await liveSite(t, { [health]: answer, [DIRECT]: direct ?? answer });
  const fetch = async (url, init = {}) => {
    if (new URL(url).host !== host) return site(url, init);

    const record = dns.states.at(-1).find(({ name }) => name === host);
    if (!record) return nobodyThere(url);
    // Nobody asks a zone that is pending, and a paused one passes nothing on
    if (!record.proxied || zone.status !== 'active' || zone.paused) return site(url, init);
    return throughCloudflare(site)(url, { ...init, headers: { ...init.headers, ...(sentKey() && { 'omega-edge-key': sentKey() }) } });
  };

  async function walk(services = ['edge', 'cloud']) {
    // One walk hands every service the same brand and the same env
    const brand = { id: 'fixture-brand', config, targets: [], enabledTargets: Object.keys(config.targets) };
    const env = ownEnv({ CLOUDFLARE_TOKEN: undefined, OMEGA_EDGE_KEY: undefined, ...envFileValues(envFile()) });
    const told = [];

    for (const service of services) {
      const operations = OPERATIONS[service].filter(({ name }) => STEPS[service].includes(name));
      assert.strictEqual(operations.length, STEPS[service].length, `the ${service} service has the steps ${STEPS[service].join(' and ')}`);

      const result = await SERVICES[service].run({
        brandId: brand.id,
        brandRoot,
        companyRoot: null,
        companyConfig: null,
        brandConfig: config,
        brand,
        targets: [],
        operations,
        options: { env, fetch, dryRun },
        cloudflareApi: token ? api : null,
        firebaseApi: fakeFirebase({ ...convergedResponses(), listHostingSites: [{ name: `projects/${PROJECT}/sites/${PROJECT}` }] }),
      });
      assert.ok(result.status !== 'error' || result.goOn, result.error);
      told.push(...(result.failed || []), ...(result.warned || []));
    }

    return told;
  }

  return {
    api,
    rules,
    envFile,
    setKey,
    walk,
    key: heldKey,
    sent: sentKey,
    deploy: () => { backend = backendWith(heldKey()); },
    visitor: () => fetch(health).then(({ status }) => status, (error) => error.cause.code),
  };
}

module.exports = { DIRECT, ruleOf, apiRecord, nobodyThere, turnedAway, backendWith, olderBackend, edgeWalk };
