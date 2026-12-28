/**
 * The named rules an env key's `requiredWhen` and `askedWhen` are written in
 * (env-schema.js), so the key list reads as plain statements and no caller
 * writes a test of its own. Presence only, never a value's shape.
 *
 * A rule is a function `(config) => boolean` carrying `text` (what a refusal
 * prints after "required by"), `note` (a clause it prints after that, if one),
 * `path` (the config path it reads, if one) and `switches` (the switch paths it
 * honours, in order: the last is the narrowest, what "Disable" turns off for
 * that ask).
 */

const { appleApps, pushEnvironments } = require('./apple-apps.js');
const { getAtPath, offAt } = require('./paths.js');
const { SHARED_SCHEMA } = require('./schema.js');
const { chosenProvider } = require('./providers.js');
const { emailProviderForRole } = require('./email-providers.js');
const { hasTargetOfType } = require('./targets.js');
const { isDemoProject } = require('./demo.js');
const { deepMerge, isPlainObject } = require('./merge.js');
const { rule, onUnlessOff, onlyWhenOn } = require('./switches.js');
const { windowsSigningStrategy, DEFAULT_WINDOWS_SIGNING_STRATEGY } = require('./windows-signing.js');

// The one target type whose default formats owe keys
const DESKTOP = 'desktop';
// What a refusal adds after a default format's path, so nobody hunts for the switch
const ON_BY_DEFAULT = 'on by default until set to false';
// The list of a brand's apps at Apple (apple-apps.js)
const APPLE_APPS_PATH = 'certificates.providers.apple.apps';

/**
 * A config path holds a value (any truthy one).
 * @param {string} path - Dotted omega.json5 path.
 * @returns {function} The rule.
 */
function holds(path) {
  return rule((config) => getAtPath(config, path), { text: path, path });
}

/**
 * A marketing switch (`marketing.<key>.enabled`: the campaigns and newsletter roles, what
 * omega sends through each by itself, the monthly prune), read by its own schema default:
 * onUnlessOff where that is `true`, onlyWhenOn where it is `false`.
 * @param {string} key - The switch's section (`campaigns`, `newsletter.recurring`, `prune`, ...).
 * @returns {function} The rule.
 */
function marketingOn(key) {
  const path = `marketing.${key}.enabled`;
  const { default: onByDefault } = SHARED_SCHEMA.find((entry) => entry.path === path);

  return onByDefault ? onUnlessOff(path) : onlyWhenOn(path);
}

/**
 * A provider is the chosen one. The path names either a `providers` map
 * (presence picks, `false` drops) or a plain value (`strategy: 'cloud'`).
 * With no name, any chosen provider holds.
 * @param {string} path - Dotted path of the map or the value.
 * @param {string} [name] - The provider that must be chosen.
 * @returns {function} The rule.
 */
function chosen(path, name) {
  const test = (config) => {
    const value = getAtPath(config, path);
    const picked = value && typeof value === 'object' ? chosenProvider(value) : value;
    return name === undefined ? Boolean(picked) : picked === name;
  };

  return rule(test, { text: name === undefined ? `${path} names a provider` : `${path}=${name}`, path });
}

/**
 * The brand declares a target of one of these types.
 * @param {...string} types - Target types ('desktop', 'mobile', ...).
 * @returns {function} The rule.
 */
function hasTarget(...types) {
  const test = (config) => types.some((type) => hasTargetOfType(config, type));
  return rule(test, { text: `a ${types.join(' or ')} target` });
}

/**
 * What each target of a type sees: its `targets.<name>` entry over the shared
 * config, the same overlay the loader resolves. A resolved view (it carries
 * its own `type`) or a config with no such entry is taken as it is.
 * @param {object} config - A brand config, or one target's resolved view.
 * @param {string} type - The target type.
 * @returns {object[]} One view per target of that type.
 */
function targetViews(config, type) {
  if (config.type === type) return [config];

  const entries = Object.values(config.targets || {}).filter((entry) => entry && entry.type === type);
  return entries.length > 0 ? entries.map((entry) => deepMerge(config, entry)) : [config];
}

/**
 * Whether one view ships a format: every platform and format defaults on, so
 * only a `false` at the platform or at the format drops it.
 * @param {object} [view] - One target's resolved view.
 * @param {string} platform - A platform ('linux', 'windows', 'chrome', ...).
 * @param {string} format - One of its formats ('snap', 'nsis', ...).
 * @returns {boolean}
 */
function formatShips(view, platform, format) {
  return getAtPath(view, `platforms.${platform}`) !== false
    && getAtPath(view, `platforms.${platform}.formats.${format}`) !== false;
}

/**
 * The desktop views that ship one format: what the build ships, defaults
 * included (formatShips, the rule platforms.js's enabledFormats reads too).
 * @param {object} config - A brand config, or one target's resolved view.
 * @param {string} platform - A desktop platform ('linux', 'windows', ...).
 * @param {string} format - One of its formats ('snap', 'nsis', ...).
 * @returns {object[]} The views; [] for a config with no desktop target.
 */
function viewsShipping(config, platform, format) {
  if (config.type !== DESKTOP && !hasTargetOfType(config, DESKTOP)) return [];

  return targetViews(config, DESKTOP).filter((view) => formatShips(view, platform, format));
}

/**
 * A desktop target ships the format: on by default, off only with `false`.
 * @param {string} platform - A desktop platform.
 * @param {string} format - One of its formats.
 * @returns {function} The rule.
 */
function ships(platform, format) {
  const path = `platforms.${platform}.formats.${format}`;
  const test = (config) => viewsShipping(config, platform, format).length > 0;

  return rule(test, { text: path, note: ON_BY_DEFAULT, path });
}

/**
 * A desktop target ships the Windows installer and signs it with this
 * strategy, the default strategy included when none is written. With a
 * provider, that same view must also name it as its cloud provider.
 * @param {string} strategy - A Windows signing strategy ('self-hosted', ...).
 * @param {string} [provider] - A cloud provider ('azure', ...).
 * @returns {function} The rule.
 */
function signsWith(strategy, provider) {
  const strategyPath = 'platforms.windows.signing.strategy';
  const providerPath = 'platforms.windows.signing.cloud.provider';
  const test = (config) => viewsShipping(config, 'windows', 'nsis')
    .some((view) => windowsSigningStrategy(view) === strategy
      && (provider === undefined || getAtPath(view, providerPath) === provider));
  const installer = `platforms.windows.formats.nsis is ${ON_BY_DEFAULT}`;

  if (provider !== undefined) {
    return rule(test, { text: `${providerPath}=${provider}`, note: `signed with ${strategyPath}=${strategy}, and ${installer}`, path: providerPath });
  }

  const isDefault = strategy === DEFAULT_WINDOWS_SIGNING_STRATEGY ? `${strategy} is the default strategy, and ` : '';
  return rule(test, { text: `${strategyPath}=${strategy}`, note: `${isDefault}${installer}`, path: strategyPath });
}

/**
 * The config names an app at Apple: a listed one, whatever the brand's targets, or its own
 * identifier with a `push`, where a target signs with it.
 * @returns {function} The rule.
 */
function namesAppleApps() {
  return rule((config) => appleApps(config).length > 0, { text: APPLE_APPS_PATH, path: APPLE_APPS_PATH });
}

/**
 * An app of the brand is sent to from this sender, in this push environment.
 * @param {string} sender - A target type that may send ('backend', 'desktop').
 * @param {string} environment - 'sandbox' or 'production'.
 * @returns {function} The rule.
 */
function sendsPush(sender, environment) {
  const test = (config) => pushEnvironments(config, { from: sender }).some((entry) => entry.environment === environment);

  return rule(test, { text: APPLE_APPS_PATH, path: APPLE_APPS_PATH });
}

/**
 * The cloud project is not a `demo-` one, which is local only. No id yet is
 * "not chosen", not demo: the cloud service asks so it can pick one.
 * @returns {function} The rule.
 */
function realProject() {
  const path = 'cloud.config.projectId';
  return rule((config) => !isDemoProject(getAtPath(config, path)), { text: `${path} is not a demo- id`, path });
}

/**
 * Every rule holds.
 * @param {...function} rules - The rules.
 * @returns {function} The rule.
 */
function all(...rules) {
  return rule((config) => rules.every((each) => each(config)), {
    text: rules.map((each) => each.text).join(' and '),
    switches: rules.flatMap((each) => each.switches),
  });
}

/**
 * At least one rule holds.
 * @param {...function} rules - The rules.
 * @returns {function} The rule.
 */
function any(...rules) {
  return rule((config) => rules.some((each) => each(config)), {
    text: rules.map((each) => each.text).join(' or '),
  });
}

/**
 * An email role is on while its switch is on (marketingOn) and `providers` picks the service
 * of its row, the pick too when none is named. The one rule the backend, `omega manage` and
 * the key asks read.
 * @param {string} role - `campaigns` or `newsletter`.
 * @returns {function} The rule, with `offLine(config)`: while the rule is off, the line that turned
 *   it off, as written and the switch first (`marketing.newsletter.enabled: false`), else that
 *   `providers` does not pick the service. And with `pick(config)`: the service `providers` picks
 *   whatever the switch says, null for none.
 */
function emailRoleOn(role) {
  const { id } = emailProviderForRole(role);
  const providers = `marketing.${role}.providers`;
  const service = `${providers}.${id}`;
  const switchOn = marketingOn(role);

  // The row's own service while nobody names one. A `false` or `null` at `providers` or above
  // it is a line somebody wrote, never "no service named"
  const pick = (config) => {
    const named = getAtPath(config, providers);
    const unnamed = named === undefined && !offAt(config, providers);

    return unnamed || isPlainObject(named) ? chosenProvider(named, id) : null;
  };
  const picked = rule((config) => pick(config) === id, { text: `${providers}=${id}`, path: providers });

  const offLine = (config) => {
    // A `null` at the switch leaves it on, so its path is walked only while it is off
    const off = offAt(config, switchOn(config) ? service : switchOn.path);

    return off ? `${off.path}: ${off.value}` : `${providers} does not pick ${id}`;
  };

  return Object.assign(all(switchOn, picked), { offLine, pick });
}

/**
 * A key's `askedWhen`: the rule per manager service that asks for it. The
 * whole holds when any service asks; `services` keeps each service's own.
 * @param {Object<string, function>} byService - Service name to its rule.
 * @returns {function} The rule, with `services`.
 */
function asks(byService) {
  return Object.assign(any(...Object.values(byService)), { services: byService });
}

// Each manager service's on/off switch, keyed by service: the one home of its
// path. The service runner skips a service its rule reads off (campaigns keeps
// its account email steps, newsletter asks emailRoleOn, which holds its switch),
// and the manager's REQUIRES row lands "Disable permanently" at the rule's `.path`.
const SERVICE_SWITCHES = {
  edge: onUnlessOff('edge.providers.cloudflare.enabled'),
  domain: onUnlessOff('domain.enabled'),
  cloud: onUnlessOff('cloud.enabled'),
  captcha: onUnlessOff('captcha.providers.recaptcha.enabled'),
  analytics: onUnlessOff('analytics.enabled'),
  search: onUnlessOff('search.providers.searchConsole.enabled'),
  monitoring: onUnlessOff('monitoring.enabled'),
  campaigns: marketingOn('campaigns'),
  newsletter: marketingOn('newsletter'),
  payment: onUnlessOff('payment.enabled'),
  forms: onUnlessOff('forms.providers.slapform.enabled'),
  chat: onUnlessOff('inbound.chat.providers.chatsy.enabled'),
  email: onUnlessOff('inbound.email.providers.replyify.enabled'),
  server: onUnlessOff('server.enabled'),
  assets: onUnlessOff('assets.enabled'),
  certificates: onUnlessOff('certificates.enabled'),
  publishing: onUnlessOff('publishing.enabled'),
  ai: onUnlessOff('ai.enabled'),
  seo: onUnlessOff('seo.enabled'),
  account: onUnlessOff('account.enabled'),
};

module.exports = { SERVICE_SWITCHES, holds, onUnlessOff, onlyWhenOn, marketingOn, emailRoleOn, chosen, hasTarget, ships, signsWith, namesAppleApps, sendsPush, realProject, all, any, asks, targetViews, formatShips };
