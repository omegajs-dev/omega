/**
 * Ensure the zone sends the brand's edge key and the visitor's address with every request to
 * `api.<domain>`, and that `.env` holds the same key: one rule of omega's own, through the one
 * logic of the rule steps (lib/ruleset-helper.js). Every other rule of the phase stays.
 *
 * The rule is made first and the key is saved after it. A `.env` with no key takes the one the
 * rule holds, so a second computer never makes another. The key is on no line and in no error.
 * An API that is open never gets a rule whose key its live backend does not hold.
 * Which brand gets a key, and how it is changed: docs/manager/edge.md.
 */
const { randomBytes } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const chalk = require('chalk').default;
const { accessTitle, targetsOfType } = require('@omega.js/config');
const { EDGE_KEY, EDGE_KEY_HEADER, VISITOR_HEADER, edgeKeys, canHaveEdgeKey, enforcesEdgeKey } = require('@omega.js/config/edge-key');
const { hideKey } = require('@omega.js/devkit/hide-key');
const { toolTargets } = require('../../../lib/brand.js');
const { writeEnvValue, envHome } = require('../../../lib/env-secret.js');
const { dryRunPlan } = require('../../../lib/run-gates.js');
const { zoneTlsCoverage } = require('../../cloud/ensure/hosting.js');
const { REQUEST_PHASE, RULE_NAME, ruleFor, zoneFault, outOfTheBrand, isBehindCloudflare, readKeyRule, sendsOneOf } = require('../lib/edge-rule.js');
const { readLiveKey, askAboutKey } = require('../lib/live-key.js');
const { ensureRules, baseRule, baseDiffers, getZoneId, hasZone } = require('../lib/ruleset-helper.js');
const { runZone } = require('../lib/run-zone.js');

const OLDER_BACKEND = 'The live backend is older than this rule: run npx omega deploy --target=backend, then npx omega manage';
const LACKS_FIRST_KEY = `The live backend does not hold the first key of ${EDGE_KEY}, so the rule keeps the one it has. For a new key, put it before the old one (${EDGE_KEY}="<new>,<old>"), deploy, then run npx omega manage. If another computer changed the key, copy its line`;
const TO_BACKEND = 'run npx omega deploy --target=backend, so the backend gets it';

// A shorter header value, such as `1`, would blank Cloudflare's own words in a refusal
const SHORTEST_SECRET = 8;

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

/** Whether a backend of this brand, its folder here or not, turns away who brings no key once it holds one. */
function canClose({ brandConfig, brandRoot, options = {} }) {
  return enforcesEdgeKey(brandConfig, toolTargets(brandRoot, targetsOfType(brandConfig, 'backend'), { env: options.env }));
}

/** What a brand is told whose `.env` holds a key while its API is not behind Cloudflare. */
async function closingDeploy(context, host) {
  const { brandConfig, cloudflareApi, zoneDomain } = context;
  const closes = 'the next deploy would close the API to everybody';
  const zone = await runZone(context, zoneDomain);

  const fault = zoneFault(zone);
  if (fault) return `${EDGE_KEY} is in .env, and ${fault.why}: ${closes}. ${fault.how}, then run npx omega manage`;

  const { covered, refused } = await zoneTlsCoverage(cloudflareApi, zone, host);
  if (covered) return `${EDGE_KEY} is in .env, and the DNS record of ${host} is not behind Cloudflare: ${closes}. Run npx omega manage --service=cloud first`;

  // Without a certificate it knows of the cloud service keeps the record off Cloudflare
  const reach = refused
    ? `omega may not see whether a certificate at Cloudflare reaches ${host} (${accessTitle(refused.key)} has no permission "${refused.permission.name}")`
    : `no certificate at Cloudflare reaches ${host}`;
  return `${EDGE_KEY} is in .env, and ${reach}, so its DNS record stays off it: ${closes}. Take ${EDGE_KEY} ${outOfTheBrand(brandConfig)}, then run npx omega deploy --target=backend`;
}

/**
 * Why the rule must not send another key than it does: visitors get through by the one it sends,
 * and Cloud Functions turn away a key they do not hold. A server of the brand's own does not.
 *
 * @param {object} context - Handler context
 * @param {string|undefined} held - The first key of `.env`, undefined with none
 * @param {object} own - What the live backend answered about that key
 * @returns {string|undefined} Undefined when it may
 */
function keptKey(context, held, own) {
  if (!canClose(context)) return undefined;

  if (!held) {
    return `The live backend holds a key that is neither in the .env nor in omega's rule at Cloudflare, so nothing is written: copy the ${EDGE_KEY} line from the computer that has it`;
  }
  if (own.edgeKey === 'none' || own.edgeKey === 'missing') return LACKS_FIRST_KEY;
  if (own.edgeKey === 'valid') return undefined;

  const why = own.problem || (own.answered ? 'its answer does not tell' : 'nothing is live at its function\'s address');
  return `The live backend did not say whether it holds the first key of ${EDGE_KEY} (${why}), so the rule keeps the one it has: run npx omega manage again`;
}

/**
 * Make the rule and the key one pair, or say why not.
 *
 * @param {object} context - Handler context
 * @returns {Promise<{ endedWell?: boolean, note?: string, warning?: string }>} `endedWell`: the
 *   rule sends the first key of `.env`, or a dry run has planned it
 */
async function makePair(context) {
  const { brandConfig, domain, options = {} } = context;
  const { env = process.env } = options;
  const host = `api.${domain}`;

  if (!canHaveEdgeKey(brandConfig)) return { note: 'No edge key: the brand has no backend at a cloud project of its own' };
  if (!hasZone(context)) return {};

  // The first of two is the new one, and the backend takes both
  const keys = edgeKeys(env[EDGE_KEY]);
  const [held] = keys;

  // A backend that holds a key turns away whoever does not come through Cloudflare, so a brand
  // gets none before its visitors do
  if (!await isBehindCloudflare(context, host)) {
    return held && canClose(context)
      ? { warning: await closingDeploy(context, host) }
      : { note: `No edge key: the DNS record of ${host} is not behind Cloudflare` };
  }

  // A live backend has to know the key before the zone sends it, so an older one is deployed
  // first, and an answer that does not tell which it is has to be asked for again
  const live = await readLiveKey(context);
  if (live.problem) {
    return { warning: `The live backend gave no clear answer (${live.problem}), so nothing is written: run npx omega manage again` };
  }

  const secrets = new Set(keys);
  const hiding = hidingValues(context, secrets);
  const { ruleset, rule: current, key: before } = await readKeyRule(hiding.cloudflareApi, getZoneId(context), host);

  if (live.answered && live.edgeKey === undefined) {
    // `omega deploy` refuses a key that the zone does not send, so it has to go first
    return { warning: held && canClose(context) && !sendsOneOf(current, host, keys)
      ? `The live backend is older than this rule, and a deploy with ${EDGE_KEY} would close the API to everybody: take ${EDGE_KEY} ${outOfTheBrand(brandConfig)}, then run npx omega deploy --target=backend, then npx omega manage`
      : OLDER_BACKEND };
  }

  const key = held || before || randomBytes(32).toString('base64url');
  secrets.add(key);

  // Asked before the write: the zone sends another key from then on
  const isOther = key !== before;
  const own = isOther && held && live.answered ? await askAboutKey(context, key) : {};
  const kept = isOther && live.edgeKey === 'valid' ? keptKey(context, held, own) : undefined;
  if (kept) return { warning: kept };

  const rule = ruleFor(host);
  await ensureRules(hiding, {
    key: 'rules-request-headers',
    phase: REQUEST_PHASE,
    label: 'request header rules',
    name: 'Request Header Rules',
    description: 'Request header rules: omega\'s own, beside the ones of the zone',
    rules: [rule],
    held: ruleset,
    own: ({ description }) => description === rule.name,
    sibling: ({ description }) => Boolean(description?.startsWith(RULE_NAME)),
    hide: withoutValues,
    expected: (configRule, currentRule) => ({
      ...baseRule(configRule, currentRule),
      action: 'rewrite',
      action_parameters: {
        headers: {
          [EDGE_KEY_HEADER]: { operation: 'set', value: key },
          [VISITOR_HEADER]: { operation: 'set', expression: 'to_string(ip.src)' },
        },
      },
    }),
    differs: (standing, expected) => baseDiffers(standing, expected)
      || standing.action !== expected.action
      || !isDeepStrictEqual(standing.action_parameters, expected.action_parameters),
  });

  // The two are one pair, so a refused rule leaves no key behind
  if (context.changes.some(({ status }) => status === 'failed')) return {};

  if (held) {
    if (!options.dryRun && isOther && ['none', 'missing'].includes(live.edgeKey) && own.edgeKey !== 'valid') {
      console.log(`      ${chalk.dim('→')} The live backend does not hold this key yet. Next: ${TO_BACKEND}`);
    }
  } else if (options.dryRun) {
    dryRunPlan(`save ${EDGE_KEY} in ${envHome(context, EDGE_KEY).place}`);
  } else {
    const place = writeEnvValue(context, EDGE_KEY, key);
    env[EDGE_KEY] = key;
    console.log(`      ${chalk.green('✓')} ${EDGE_KEY} saved in ${place}. Next: ${TO_BACKEND}`);
  }

  return { endedWell: true };
}

/**
 * The step. What it came to stays on the run's `brand`, for the `edge-key` step later in the
 * walk, which hands the words of this one back as `said`, so none is printed or counted twice.
 */
module.exports = async function ensureRulesRequestHeaders(context) {
  const { endedWell = false, note, warning } = await makePair(context);
  const words = warning || note;
  context.brand.edgeStep = { endedWell, said: words };

  if (!words || words === context.said) return;

  console.log(`      ${warning ? `${chalk.yellow('⚠')} ${warning}` : chalk.dim(`⊘ ${note}`)}`);
  if (warning) return { status: 'warned', reason: warning };
};
