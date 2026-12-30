/**
 * What the brand's Cloudflare zone does for its API, read here by both who have to know: the
 * step that keeps the rule of the edge key (ensure/rules-request-headers.js), and `omega deploy`,
 * since a backend that holds a key turns everybody away while the zone sends none of its keys.
 */
const { resolvedBrandHost, sourceRepo } = require('@omega.js/config');
const { getApexDomain } = require('@omega.js/config/apex-domain');
const { EDGE_KEY, EDGE_KEY_HEADER } = require('@omega.js/config/edge-key');
const { buildSecretArgs } = require('@omega.js/devkit/actions-secrets');
const { CloudflareAPI, listAll } = require('./cloudflare-api.js');
const { baseDiffers, fetchRuleset } = require('./ruleset-helper.js');
const { runZone, isActive } = require('./run-zone.js');

// The phase of the rules that change a request's headers on its way to the brand
const REQUEST_PHASE = 'http_request_late_transform';

// How the name of every brand's rule begins, its host behind it
const RULE_NAME = 'omega: key of ';

/** The rule of one API's key, as config would write it. */
const ruleFor = (host) => ({ name: `${RULE_NAME}${host}`, expression: `(http.host eq "${host}")`, enabled: true });

// Cloudflare keeps a header's name as it was written, and a hand can write it in capitals
const isKeyHeader = (name) => name.toLowerCase() === EDGE_KEY_HEADER;

/** The key a rule sends, undefined for one that sends none. */
function keyOf(rule) {
  const [, header] = Object.entries(rule?.action_parameters?.headers || {}).find(([name]) => isKeyHeader(name)) || [];

  return header?.value;
}

/**
 * What keeps a whole zone from passing requests on, whatever its DNS records say, and what a
 * person does about it, since no command of omega can. Cloudflare calls a paused zone active too.
 *
 * @param {object} zone - The zone as Cloudflare answers it
 * @returns {{ why: string, how: string }|null} Null for a zone in charge of its domain
 */
function zoneFault(zone) {
  if (!isActive(zone)) return { why: 'the domain\'s nameservers are not at Cloudflare yet', how: 'Set them at the registrar' };
  if (zone.paused) return { why: 'Cloudflare is paused for the domain', how: 'End the pause in Cloudflare\'s dashboard' };

  return null;
}

/**
 * The command that takes away the copy of the key GitHub keeps for its deploys, '' with no repo.
 * It is `gh`'s own: no command of omega deletes it while a backend of the brand asks for the key.
 */
function deleteAtGitHub(brandConfig) {
  const repo = sourceRepo(brandConfig);

  return repo ? `gh ${buildSecretArgs({ repo: repo.slug, key: EDGE_KEY, verb: 'delete' }).join(' ')}` : '';
}

/** How the key leaves a brand, as the words behind "take it". */
function outOfTheBrand(brandConfig) {
  const command = deleteAtGitHub(brandConfig);

  return `out of the .env${command && `, run ${command}`}`;
}

/**
 * Whether Cloudflare passes on the requests to a host: its zone is in charge of the domain,
 * and its own DNS record of the host is proxied.
 *
 * @param {object} context - `brand`, `zoneDomain` and `cloudflareApi`, as runZone takes them
 * @param {string} host - The host, `api.<domain>`
 * @returns {Promise<boolean>}
 */
async function isBehindCloudflare(context, host) {
  const zone = await runZone(context, context.zoneDomain);
  if (!zone || zoneFault(zone)) return false;

  const records = await listAll(context.cloudflareApi, `/zones/${zone.id}/dns_records?per_page=5000`);

  return records.some((record) => record.name === host && record.proxied === true);
}

/**
 * The rule of one API's key as the zone holds it.
 *
 * @param {object} cloudflareApi - The client
 * @param {string} zoneId - The zone
 * @param {string} host - The host, `api.<domain>`
 * @returns {Promise<{ ruleset: object|null, rule: object|undefined, key: string|undefined }>}
 *   `ruleset` is the whole phase, null for one never used, and `key` what the rule sends
 */
async function readKeyRule(cloudflareApi, zoneId, host) {
  const ruleset = await fetchRuleset(cloudflareApi, zoneId, REQUEST_PHASE);
  const rule = ruleset?.rules?.find(({ description }) => description === ruleFor(host).name);

  return { ruleset, rule, key: keyOf(rule) };
}

/** Whether a zone's rule is on for a host, and sends one of these keys. */
function sendsOneOf(rule, host, keys) {
  return Boolean(rule) && !baseDiffers(rule, ruleFor(host)) && keys.includes(keyOf(rule));
}

/**
 * Whether a request to the brand's API brings the backend one of these keys: Cloudflare passes
 * it on, and the rule sends one. No key is on a line, nor in what this answers.
 *
 * @param {object} brandConfig - The brand's config, or its backend's resolved view
 * @param {string[]} keys - The keys the backend takes
 * @param {{ env: object }} options - The environment holding CLOUDFLARE_TOKEN
 * @returns {Promise<{ sent: boolean, behind: boolean, fault?: { why: string, how: string }|null }>}
 *   `behind`: whether Cloudflare passes it on, and `fault` what keeps the whole zone from it
 * @throws {Error} No token, or a question Cloudflare did not answer
 */
async function readKeySent(brandConfig, keys, { env }) {
  const domain = resolvedBrandHost(brandConfig);
  const host = `api.${domain}`;
  const context = { brand: {}, zoneDomain: getApexDomain(domain), cloudflareApi: new CloudflareAPI({ env }) };

  const behind = await isBehindCloudflare(context, host);
  // Kept by the question above, undefined for a domain Cloudflare has no zone of
  const { zone } = context.brand;
  if (!behind) return { sent: false, behind, fault: zone && zoneFault(zone) };

  const { rule } = await readKeyRule(context.cloudflareApi, zone.id, host);

  return { sent: sendsOneOf(rule, host, keys), behind };
}

module.exports = {
  REQUEST_PHASE, RULE_NAME, ruleFor, zoneFault, deleteAtGitHub, outOfTheBrand, isBehindCloudflare, readKeyRule, sendsOneOf, readKeySent,
};
