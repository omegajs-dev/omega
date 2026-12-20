/**
 * Brand-root package.json script healing: guarantees a `manage` and a `deploy`
 * script, so `npm run manage` and `npm run deploy` work in every brand. A
 * missing key is minted; an existing value is never rewritten, and every other
 * script, key, and ordering is untouched.
 */

// The brand root's script values: the scaffold writes all three, the heal mints a missing manage and deploy
const DEPLOY_SCRIPT = 'omega deploy';
const START_SCRIPT = 'omega dev';
const MANAGE_SCRIPT = 'omega manage';

/**
 * Heal a package.json's scripts map. Pure: never touches disk.
 *
 * @param {Object} pkg - parsed package.json
 * @returns {{ scripts: Object, changes: string[] }}
 *   scripts = the healed map (same key order, minted scripts appended)
 *   changes = one `key: 'value'` line per heal, empty when converged
 */
function healPackageScripts(pkg) {
  const scripts = { ...((pkg || {}).scripts || {}) };
  const changes = [];

  // The manager's own retry hints print `npm run manage`, so every brand root must answer it
  if (!scripts.manage) {
    scripts.manage = MANAGE_SCRIPT;
    changes.push(`manage: '${MANAGE_SCRIPT}'`);
  }

  if (!scripts.deploy) {
    scripts.deploy = DEPLOY_SCRIPT;
    changes.push(`deploy: '${DEPLOY_SCRIPT}'`);
  }

  return { scripts, changes };
}

/**
 * Sync a TARGET manifest's scripts to the scripts its framework writes. A key
 * the framework writes takes its value on every run, a hand edit included; any
 * other key is the consumer's own and never touched.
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

  for (const [key, value] of Object.entries(manifest)) {
    if (brandOwned.has(key) || scripts[key] === value) continue;

    scripts[key] = value;
    changes.push(`${key}: '${value}'`);
  }

  const skipped = Object.keys(manifest).filter((key) => brandOwned.has(key));

  return { scripts, changes, skipped };
}

module.exports = { healPackageScripts, syncTargetScripts, DEPLOY_SCRIPT, START_SCRIPT, MANAGE_SCRIPT };
