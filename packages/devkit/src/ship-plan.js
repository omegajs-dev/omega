/**
 * The ship plan:
 * what a brand's declaration says a target ships, and the ONE wording a
 * missing ship credential and a missing listing are reported in, so the manage
 * walk's `publishing` service, the desktop publish and the extension publish
 * say the same thing in the same words. @omega.js/config's platforms.js owns
 * what each format is and needs; which keys a brand still owes is its
 * missingEnvKeys for `publish`. Values are never read here, only names.
 */

const { enabledFormats, formatKeys, getAtPath, schemaRule, FORMATS } = require('@omega.js/config');

// The ONE walk that collects every ship credential. Named in each refusal, so
// the fix is a command away instead of a hunt through the env schema.
const PUBLISHING_WALK = 'omega manage --service publishing';

/**
 * Everything a target ships, each entry carrying what it needs.
 *
 * @param {object} config - A resolved target config (the declaration is read
 *   at `config.platforms`, which is where `targets.<name>.platforms` resolves).
 * @param {string} target - Target type ('desktop' | 'extension').
 * @returns {Array<object>} In offer order: `{ platform, format, options, kind,
 *   ext, label, console, path, requires, listing }`. `path` is the declaration
 *   that enabled it, `requires` is narrowed to THIS brand, and `listing` names
 *   the config paths the format cannot ship without.
 */
function shipPlan(config, target) {
  return enabledFormats(config, target).map((entry) => {
    const spec = FORMATS[target][entry.platform][entry.format];
    const { requires, listing } = formatKeys(target, entry.platform, entry.format, config);

    return {
      ...entry,
      kind: spec.kind,
      ...(spec.ext ? { ext: spec.ext } : {}),
      ...(spec.label ? { label: spec.label } : {}),
      ...(spec.console ? { console: spec.console } : {}),
      path: `platforms.${entry.platform}.formats.${entry.format}`,
      requires,
      listing,
    };
  });
}

/**
 * The refusal a missing ship credential earns: ONE line shape per key,
 * `<KEY> (required by <path>): <the fix>`, the same shape push-secrets prints,
 * so the two rungs of the same story read alike.
 *
 * @param {Array<{ text, label }>} missing - @omega.js/config's missingEnvKeys
 *   rows for `publish`: each names its key, the format that needs it, its label.
 * @returns {string} The message: a publish throws it, and the manage walk warns with it.
 */
function shipKeyRefusal(missing) {
  const lines = missing.map(({ text, label }) => `  ${text}: `
    + `${label} cannot publish without it. Run \`${PUBLISHING_WALK}\` (it asks for the key and saves it), then re-run.`);

  return `${missing.length} ship credential(s) this brand's declaration requires are empty in the .env cascade (company/brand/target).\n${lines.join('\n')}`;
}

// What a store's `listing` paths name, by the last word of the path: what each value
// is called, and how a human gets it.
const LISTING_VALUES = {
  id: { name: 'listing id', how: (consoleUrl) => `create the listing at ${consoleUrl}` },
  publisher: { name: 'publisher ID', how: (consoleUrl) => `copy the publisher ID from Publisher > Settings at ${consoleUrl}` },
};

/**
 * What one `listing` path names.
 *
 * @param {string} path - A config path ending in a LISTING_VALUES word.
 * @returns {{ name: string, how: function(string): string }} Its name, and how to
 *   get it from the store's console page.
 */
function listingValue(path) {
  return LISTING_VALUES[path.split('.').pop()];
}

/**
 * A store's `listing` paths, sorted by whether the target declares a value there.
 *
 * @param {object} config - A resolved target config, as shipPlan takes it (a brand
 *   config's `targets.<name>` entry is one).
 * @param {string} target - The target's NAME.
 * @param {string[]} listing - The store's `listing` paths.
 * @returns {{ declared: string[], missing: string[] }} As the brand-config paths a human sets.
 */
function listingPaths(config, target, listing) {
  const pathsWhere = (declared) => listing
    .filter((path) => Boolean(getAtPath(config, path)) === declared)
    .map((path) => `targets.${target}.${path}`);

  return { declared: pathsWhere(true), missing: pathsWhere(false) };
}

/**
 * The step a store's missing listing values leave a human. The store assigns them,
 * so no lane can mint one: the publish and the manage walk print this instead.
 *
 * @param {object} store
 * @param {string} store.label - The store's name ('Chrome Web Store').
 * @param {string} store.console - The page the listing is created on.
 * @param {string[]} store.paths - The brand-config paths still empty.
 * @param {string} [store.asset] - The release asset to upload, when a lane has one.
 * @returns {string} One line.
 */
function listingManualStep({ label, console: consoleUrl, paths, asset }) {
  const values = paths.map(listingValue);
  const steps = values.map((value) => value.how(consoleUrl));
  if (asset && values.includes(LISTING_VALUES.id)) steps.push(`upload ${asset} from the release`);

  // An answer every brand of a company shares belongs in the company's file
  const shared = values.filter((value, index) => schemaRule(paths[index])?.answerLevel === 'company').map((value) => value.name);
  const home = shared.length > 0 ? ` (the ${shared.join(' and the ')} in the company's, when the brand has one)` : '';

  return `${label} has no ${values.map((value) => value.name).join(' and no ')} yet: ${steps.join(', ')}, then set ${paths.join(' and ')} in config/omega.json5${home} and re-run.`;
}

module.exports = { shipPlan, shipKeyRefusal, listingValue, listingPaths, listingManualStep, PUBLISHING_WALK };
