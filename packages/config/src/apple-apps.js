/**
 * The apps a brand has at Apple, read off `certificates.providers.apple`: its list, the keys
 * beside it that fill an item in, who sends notifications to each app, and the check of all
 * that. Every reader asks here: the certificates service, the push rows of the env schema, a
 * backend, and what a desktop app is packed with.
 */

const { brandBundleId } = require('./bundle-id.js');
const { isPlainObject } = require('./merge.js');
const { getAtPath, itemPath } = require('./paths.js');
const { APPLE_PUSH_ENVIRONMENTS } = require('./schema-apple.js');
const { hasTargetOfType } = require('./targets.js');

const APPLE_PATH = 'certificates.providers.apple';
const PUSH_CAPABILITY = 'PUSH_NOTIFICATIONS';

// The target types that sign an app under the brand's own identifier, and Apple's word for each
const SIGNED_FOR = { mobile: 'IOS', desktop: 'MACOS' };

// The one sender that runs from what a deploy sends, so a brand with no such target has none
const DEPLOYED_SENDER = 'backend';

const listOf = (value) => (Array.isArray(value) ? value : []);
const quoted = (words) => words.map((word) => JSON.stringify(word)).join(', ');

/**
 * The target types that may send a notification: the `targets` of the push rows, in their order.
 * @returns {string[]}
 */
function applePushSenders() {
  // Loaded at the call: the rows are written with env-when.js, which loads this file
  const { APPLE_PUSH_ROWS } = require('./env-schema-apple.js');

  return [...new Set(APPLE_PUSH_ROWS.flatMap(({ targets }) => targets))];
}

/**
 * The Apple platforms the brand's own identifier is signed for, off its targets. A brand with
 * none signs nothing under it: no app has it, so it is never registered and never sent to.
 * @param {object} config - A brand config, or one target's resolved view.
 * @returns {string[]} Apple's words, `IOS` and `MACOS`.
 */
function applePlatforms(config) {
  return Object.entries(SIGNED_FOR).filter(([type]) => hasTargetOfType(config, type)).map(([, platform]) => platform);
}

/**
 * Every app the brand has at Apple that its config names, each field filled in.
 * @param {object} config - A brand config, or one target's resolved view.
 * @returns {Array<{ bundleId: string, name: string, capabilities: string[], push: string[], pushFrom: string[] }>}
 *   The brand's own identifier first, when a `push` stands beside the list, a target of the brand
 *   signs with it and no item names it.
 */
function appleApps(config) {
  const apple = getAtPath(config, APPLE_PATH);
  if (!isPlainObject(apple)) return [];

  const listed = listOf(apple.apps).filter(isPlainObject);
  const own = listOf(apple.push).length > 0 && applePlatforms(config).length > 0 ? brandBundleId(config) : null;
  const counted = own && !listed.some(({ bundleId }) => bundleId === own) ? [{ bundleId: own }] : [];

  const firstSender = applePushSenders().find((type) => hasTargetOfType(config, type));
  const { name, id } = getAtPath(config, 'brand') || {};

  return [...counted, ...listed].map((item) => {
    const push = listOf(item.push ?? apple.push);
    const capabilities = listOf(item.capabilities ?? apple.capabilities);

    return {
      bundleId: item.bundleId,
      name: item.name || name || id,
      capabilities: [...new Set([...capabilities, ...(push.length > 0 ? [PUSH_CAPABILITY] : [])])],
      push: [...push],
      pushFrom: [...listOf(item.pushFrom ?? apple.pushFrom ?? (firstSender && [firstSender]))],
    };
  });
}

/**
 * The apps one sender sends to.
 * @param {object} config - As appleApps takes it.
 * @param {string} sender - A type of applePushSenders().
 * @returns {object[]} appleApps' entries.
 */
function appsSentFrom(config, sender) {
  return appleApps(config).filter(({ push, pushFrom }) => push.length > 0 && pushFrom.includes(sender));
}

/**
 * The push environments the brand's apps name, each once.
 * @param {object} config - As appleApps takes it.
 * @param {object} [options]
 * @param {string} [options.from] - Only of the apps this sender sends to.
 * @returns {Array<{ environment: string, topic: string }>} `topic` the first app that names it.
 */
function pushEnvironments(config, { from } = {}) {
  const apps = from ? appsSentFrom(config, from) : appleApps(config);

  return APPLE_PUSH_ENVIRONMENTS.flatMap((environment) => {
    const app = apps.find(({ push }) => push.includes(environment));

    return app ? [{ environment, topic: app.bundleId }] : [];
  });
}

/** What is wrong with a `pushFrom`, null when nothing is or none is written. */
function senderFault(config, pushFrom) {
  if (pushFrom === undefined || pushFrom === null) return null;

  const senders = applePushSenders();
  const known = `a sender is one of [${senders.join(', ')}]`;
  if (!Array.isArray(pushFrom)) return `pushFrom must be a list, and ${known}`;

  const unknown = pushFrom.filter((word) => !senders.includes(word));
  if (unknown.length > 0) return `pushFrom names ${quoted(unknown)}, and ${known}`;

  return pushFrom.includes(DEPLOYED_SENDER) && !hasTargetOfType(config, DEPLOYED_SENDER)
    ? `pushFrom names ${quoted([DEPLOYED_SENDER])}, and this brand has no ${DEPLOYED_SENDER} target: ${known}`
    : null;
}

/** What is wrong with a list of texts, null when nothing is or none is written. */
function listFault(field, value, allowed) {
  if (value === undefined || value === null) return null;

  const which = allowed ? `one of [${allowed.join(', ')}]` : 'a text';
  if (!Array.isArray(value)) return `${field} must be a list, each item ${which}`;

  const wrong = value.filter((word) => (allowed ? !allowed.includes(word) : typeof word !== 'string'));
  return wrong.length > 0 ? `${field} names ${quoted(wrong)}, and each item is ${which}` : null;
}

/**
 * What the schema's rules cannot judge of the apps: the fields of each list item, and who sends.
 * @param {object} config - The resolved config.
 * @returns {string[]} One line for each item that is wrong, by its place in the list, and one for
 *   a wrong `pushFrom` beside it.
 */
function appleAppErrors(config) {
  const apple = getAtPath(config, APPLE_PATH);
  if (!isPlainObject(apple)) return [];

  const beside = senderFault(config, apple.pushFrom);
  const listed = listOf(apple.apps);
  const items = listed.flatMap((item, index) => {
    // What is no object has its line from the schema's `itemType`
    if (!isPlainObject(item)) return [];

    const named = typeof item.bundleId === 'string' && item.bundleId;
    const first = listed.findIndex((other) => other?.bundleId === item.bundleId);
    const faults = [
      named ? null : 'bundleId is required, the app\'s whole identifier (com.mycompany.my.brand.mobile)',
      named && first < index ? `bundleId ${quoted([item.bundleId])} stands in the list already, at ${itemPath('apps', first)}` : null,
      item.name === undefined || item.name === null || typeof item.name === 'string' ? null : 'name must be a text',
      listFault('capabilities', item.capabilities),
      listFault('push', item.push, APPLE_PUSH_ENVIRONMENTS),
      senderFault(config, item.pushFrom),
    ].filter(Boolean);

    return faults.length > 0 ? [`config.${itemPath(`${APPLE_PATH}.apps`, index)}: ${faults.join('; ')}`] : [];
  });

  return [...(beside ? [`config.${APPLE_PATH}.${beside}`] : []), ...items];
}

module.exports = { APPLE_PUSH_ENVIRONMENTS, applePushSenders, applePlatforms, appleApps, appsSentFrom, pushEnvironments, appleAppErrors };
