/**
 * Ensure the zone sends the brand's edge key and the visitor's address with every request to
 * `api.<domain>`, and that `.env` holds the same key: one rule of omega's own, through the one
 * logic of the rule steps (lib/ruleset-helper.js). Every other rule of the phase stays.
 *
 * The rule is made first and the key is saved after it. A `.env` with no key takes the one the
 * rule holds, so a second computer never makes another. The key is on no line and in no error.
 * Which brand gets one, and how it is changed: docs/manager/edge.md.
 */
const { randomBytes } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const chalk = require('chalk').default;
const { EDGE_KEY, EDGE_KEY_HEADER, VISITOR_HEADER, edgeKeys, canHaveEdgeKey } = require('@omega.js/config/edge-key');
const { writeEnvValue, envHome } = require('../../../lib/env-secret.js');
const { dryRunPlan } = require('../../../lib/run-gates.js');
const { hideKey } = require('../../../lib/webhook-key.js');
const { listAll } = require('../lib/cloudflare-api.js');
const { readLiveKey, lacksKey } = require('../lib/live-key.js');
const { ensureRules, baseRule, baseDiffers, getZoneId, hasZone } = require('../lib/ruleset-helper.js');

const OLDER_BACKEND = 'The live backend is older than this rule: run npx omega deploy --target=backend, then npx omega manage';
const TO_BACKEND = 'run npx omega deploy --target=backend, so the backend gets it';

// How the name of every brand's rule begins, its host behind it
const RULE_NAME = 'omega: key of ';

// A shorter header value, such as `1`, would blank Cloudflare's own words in a refusal
const SHORTEST_SECRET = 8;

// Cloudflare keeps a header's name as it was written, and a hand can write it in capitals
const isKeyHeader = (name) => name.toLowerCase() === EDGE_KEY_HEADER;

/** The key a rule sends, undefined for one that sends none. */
function keyOf(rule) {
  const [, header] = Object.entries(rule?.action_parameters?.headers || {}).find(([name]) => isKeyHeader(name)) || [];

  return header?.value;
}

/** What a header is set to: a text, or an expression, which can hold one. */
const setTo = ({ value, expression }) => [value, expression].filter(Boolean);

/** A rule as the read on disk holds it: `***` for every header value, since any can be a secret. */
function withoutValues(rule) {
  if (!rule.action_parameters?.headers) return rule;

  const headers = Object.entries(rule.action_parameters.headers).map(([name, header]) => [
    name,
    Object.fromEntries(Object.entries(header).map(([field, text]) => [field, field === 'operation' ? text : '***'])),
  ]);

  return { ...rule, action_parameters: { ...rule.action_parameters, headers: Object.fromEntries(headers) } };
}

/** Whether Cloudflare passes on the requests to a host, by the zone's own DNS record of it. */
async function isBehindCloudflare(context, host) {
  const records = await listAll(context.cloudflareApi, `/zones/${getZoneId(context)}/dns_records?per_page=5000`);

  return records.some((record) => record.name === host && record.proxied === true);
}

/**
 * The context with a client whose refusals hold `***` for each of these texts, and for every
 * header value of the rules it has read.
 *
 * @param {object} context - Handler context
 * @param {Set<string>} secrets - The keys, which the step adds to as it learns them
 * @returns {object}
 */
function hidingValues(context, secrets) {
  const makeRequest = async (...call) => {
    try {
      const answer = await context.cloudflareApi.makeRequest(...call);

      (answer.result?.rules || [])
        .flatMap((rule) => Object.values(rule.action_parameters?.headers || {}).flatMap(setTo))
        .filter((text) => text.length >= SHORTEST_SECRET)
        .forEach((text) => secrets.add(text));

      return answer;
    } catch (error) {
      // The longest first, since one can hold another
      error.message = [...secrets].sort((a, b) => b.length - a.length).reduce((text, secret) => hideKey(text, secret), error.message);
      throw error;
    }
  };

  return { ...context, cloudflareApi: { makeRequest } };
}

module.exports = async function ensureRulesRequestHeaders(context) {
  const { brandConfig, domain, isSubdomainProject, options = {} } = context;
  const { env = process.env } = options;
  const host = `api.${domain}`;

  if (!canHaveEdgeKey(brandConfig)) {
    console.log(`      ${chalk.dim('⊘ No edge key: the brand has no backend at a cloud project of its own')}`);
    return;
  }
  if (!hasZone(context)) return;

  // The certificate of a zone ends one name deep, so a subdomain's API is seldom behind it
  if (isSubdomainProject && !await isBehindCloudflare(context, host)) {
    console.log(`      ${chalk.dim(`⊘ No edge key: the DNS record of ${host} is not behind Cloudflare`)}`);
    return;
  }

  // A live backend has to know the key before the zone sends it, so an older one is deployed
  // first, and an answer that does not tell which it is has to be asked for again
  const live = await readLiveKey(context);
  const reason = live.problem
    ? `The live backend gave no clear answer (${live.problem}), so nothing is written: run npx omega manage again`
    : live.answered && live.edgeKey === undefined && OLDER_BACKEND;
  if (reason) {
    console.log(`      ${chalk.yellow('⚠')} ${reason}`);
    return { status: 'warned', reason };
  }

  // The first of two is the new one, and the backend takes both
  const [held] = edgeKeys(env[EDGE_KEY]);
  const secrets = new Set(edgeKeys(env[EDGE_KEY]));
  const rule = { name: `${RULE_NAME}${host}`, expression: `(http.host eq "${host}")`, enabled: true };
  let key;
  let before;

  await ensureRules(hidingValues(context, secrets), {
    key: 'rules-request-headers',
    phase: 'http_request_late_transform',
    label: 'request header rules',
    name: 'Request Header Rules',
    description: 'Request header rules: omega\'s own, beside the ones of the zone',
    rules: [rule],
    own: ({ description }) => description === rule.name,
    sibling: ({ description }) => Boolean(description?.startsWith(RULE_NAME)),
    hide: withoutValues,
    expected: (configRule, currentRule) => {
      before = keyOf(currentRule);
      key = held || before || randomBytes(32).toString('base64url');
      secrets.add(key);

      return {
        ...baseRule(configRule, currentRule),
        action: 'rewrite',
        action_parameters: {
          headers: {
            [EDGE_KEY_HEADER]: { operation: 'set', value: key },
            [VISITOR_HEADER]: { operation: 'set', expression: 'to_string(ip.src)' },
          },
        },
      };
    },
    differs: (current, expected) => baseDiffers(current, expected)
      || current.action !== expected.action
      || !isDeepStrictEqual(current.action_parameters, expected.action_parameters),
  });

  // The two are one pair, so a refused rule leaves no key behind
  if (context.changes.some(({ status }) => status === 'failed')) return;

  if (held) {
    if (!options.dryRun && live.answered && key !== before && await lacksKey(context, key)) {
      console.log(`      ${chalk.dim('→')} The live backend does not hold this key yet. Next: ${TO_BACKEND}`);
    }
    return;
  }

  if (options.dryRun) {
    dryRunPlan(`save ${EDGE_KEY} in ${envHome(context, EDGE_KEY).place}`);
    return;
  }

  const place = writeEnvValue(context, EDGE_KEY, key);
  env[EDGE_KEY] = key;
  console.log(`      ${chalk.green('✓')} ${EDGE_KEY} saved in ${place}. Next: ${TO_BACKEND}`);
};
