/**
 * Brand-root package.json script healing — guarantees a `deploy` script, so
 * `npm run deploy` works in every brand, and migrates the legacy
 * `start: 'omega'` shape to the current convention (`npm start` boots the dev
 * stack, `npm run manage` runs the manage cycle — as the NAMED verb
 * `omega manage` since #229). Script VALUES only, and
 * only the ones named here: every other script, key, and ordering is untouched.
 */

// The scripts minted when a brand root is missing them
const DEPLOY_SCRIPT = 'omega deploy';
const START_SCRIPT = 'omega dev';
const MANAGE_SCRIPT = 'omega manage';

// The pre-migration `start` value: a bare manage cycle on `npm start`
const LEGACY_START_SCRIPT = 'omega';

// The pre-migration `manage` value: a bare `omega` prints help now (#229),
// so a brand still carrying it would run nothing at all
const LEGACY_MANAGE_SCRIPT = 'omega';

/**
 * Heal a package.json's scripts map. Pure — never touches disk.
 *
 * @param {Object} pkg - parsed package.json
 * @returns {{ scripts: Object, changes: string[] }}
 *   scripts = the healed map (same key order, minted scripts appended)
 *   changes = one `key: 'value'` line per heal, empty when converged
 */
function healPackageScripts(pkg) {
  const scripts = { ...((pkg || {}).scripts || {}) };
  const changes = [];

  // The migration: only the legacy value moves — a brand that customized
  // `start` to something of its own keeps it
  if (scripts.start === LEGACY_START_SCRIPT) {
    scripts.start = START_SCRIPT;
    changes.push(`start: '${START_SCRIPT}'`);
  }

  // Minted whenever missing (a new key overwrites nothing): the manager's own
  // retry hints print `npm run manage`, so every brand root must answer it.
  // The same migration rule as `start` above — only the legacy value moves,
  // a brand that customized `manage` keeps it.
  if (!scripts.manage) {
    scripts.manage = MANAGE_SCRIPT;
    changes.push(`manage: '${MANAGE_SCRIPT}'`);
  } else if (scripts.manage === LEGACY_MANAGE_SCRIPT) {
    scripts.manage = MANAGE_SCRIPT;
    changes.push(`manage: '${MANAGE_SCRIPT}'`);
  }

  if (!scripts.deploy) {
    scripts.deploy = DEPLOY_SCRIPT;
    changes.push(`deploy: '${DEPLOY_SCRIPT}'`);
  }

  return { scripts, changes };
}

// A retired command older frameworks chained into a target's scripts, at the
// head, mid-chain or alone. A script still naming it dies at
// `Unknown command "setup"`; the segment was never the consumer's own.
const RETIRED_SETUP_COMMAND = 'npx omega setup';

/**
 * The pre-#675 residue check: does this script value still run the retired
 * command as one leg of its `&&` chain?
 */
function hasRetiredSetup(value) {
  return value.split('&&').some((segment) => segment.trim() === RETIRED_SETUP_COMMAND);
}

/**
 * The value with the retired leg dropped — `''` when the whole script WAS the
 * retired command and nothing else is left to run.
 */
function withoutRetiredSetup(value) {
  return value
    .split('&&')
    .map((segment) => segment.trim())
    .filter((segment) => segment !== RETIRED_SETUP_COMMAND)
    .join(' && ');
}

/**
 * Sync a TARGET manifest's scripts to the scripts its framework writes. A key
 * the framework writes takes its value on every run, a hand edit included; any
 * other key is the consumer's own and only loses a retired `npx omega setup`.
 * A fresh target needs this walk: the dev fan-out reaches the verb that would
 * write its scripts THROUGH those scripts.
 * @param {Object} pkg - parsed target package.json
 * @param {Object} projectScripts - the scripts the framework writes into a target
 * @param {string[]} [brandOwnedKeys] - declared keys this target owns, never written here
 *   (a custom-server backend's `start` and `deploy`)
 * @returns {{ scripts: Object, changes: string[], skipped: string[] }} skipped = the brand-owned keys
 */
function syncTargetScripts(pkg, projectScripts, brandOwnedKeys = []) {
  const scripts = { ...((pkg || {}).scripts || {}) };
  const manifest = projectScripts || {};
  const brandOwned = new Set(brandOwnedKeys);
  const changes = [];

  for (const [key, value] of Object.entries(scripts)) {
    if (brandOwned.has(key) || !hasRetiredSetup(value)) continue;

    const healed = manifest[key] === undefined ? withoutRetiredSetup(value) : manifest[key];
    if (healed) {
      scripts[key] = healed;
      changes.push(`${key}: '${healed}' (was '${RETIRED_SETUP_COMMAND}')`);
    } else {
      delete scripts[key];
      changes.push(`${key}: removed (was '${RETIRED_SETUP_COMMAND}')`);
    }
  }

  for (const [key, value] of Object.entries(manifest)) {
    if (brandOwned.has(key) || scripts[key] === value) continue;

    scripts[key] = value;
    changes.push(`${key}: '${value}'`);
  }

  const skipped = Object.keys(manifest).filter((key) => brandOwned.has(key));

  return { scripts, changes, skipped };
}

module.exports = { healPackageScripts, syncTargetScripts, DEPLOY_SCRIPT, START_SCRIPT, MANAGE_SCRIPT };
