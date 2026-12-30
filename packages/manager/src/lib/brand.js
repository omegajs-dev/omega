/**
 * Brand loading: the brand root from any cwd inside it, its config through
 * @omega.js/config, and the target dirs under targets/.
 *
 * A dir maps to the framework its brand declares (`targets.<name>.type`), else
 * to the one its own config/omega.json5 declares. An unmapped dir surfaces as a
 * workspace-service warning, never a silent skip. A CUSTOM target leaves
 * `target` NULL on purpose, so every framework service's
 * `filter((entry) => entry.target)` skips it (docs/manager/index.md § Custom
 * targets).
 */

const fs = require('node:fs');
const path = require('node:path');
const JSON5 = require('json5');

// resolveBrandRoot lives in @omega.js/config: the hierarchy walk has ONE
// home there, alongside findBrandRoot and the env cascade.
const { loadConfig, resolveConfigPath, getEnabledTargets, resolveBrandRoot, resolveProjectType } = require('@omega.js/config');
const { isPlainObject } = require('@omega.js/config/merge');
const { DEFAULTS, templateObject } = require('../config.js');
const { customTargetNames } = require('./custom-target.js');

/**
 * Read a target's raw omega.json5 (no merge, no validation) purely to see which
 * targets it declares. Discovery must never throw — validation is the
 * workspace service's job.
 */
function readDeclaredTargets(targetPath) {
  const configPath = resolveConfigPath(targetPath);
  if (!configPath) return null;

  try {
    const raw = JSON5.parse(fs.readFileSync(configPath, 'utf8'));
    const targets = getEnabledTargets(raw);
    return targets.length > 0 ? targets : null;
  } catch {
    return null;
  }
}

/**
 * What a target's entry says of how it RUNS: a backend's own `projectType`, the loader's answer
 * for its folder. Every other type has one shape, so its entry carries no key.
 *
 * @param {string} type - The target's type
 * @param {string} targetPath - Its folder, which need not be there yet
 * @param {object} options - `env` and `environment`, as resolveProjectType takes them
 * @returns {{ projectType?: 'firebase'|'custom' }}
 */
function kindOf(type, targetPath, options) {
  return type === 'backend' ? { projectType: resolveProjectType(targetPath, options) } : {};
}

/**
 * Discover the targets under {brandRoot}/targets. A brand with no `targets/`
 * folder discovers none.
 *
 * @param {string} brandRoot - Absolute brand-monorepo root
 * @param {object} [options]
 * @param {object} [options.env] - The environment a backend's config is resolved in (default: process.env)
 * @param {string} [options.environment] - The overlay it is resolved with (default: the running one)
 * @returns {Array<{ name, dir, path, target, projectType, declaredTargets }>} -
 *   One entry per target directory; `target` is null when unmapped (workspace
 *   warns), and `projectType` rides each backend's entry only, its own.
 */
function discoverTargets(brandRoot, { env = process.env, environment } = {}) {
  // The brand file's own raw view, read here (never through loadBrand, which
  // calls US) purely to learn what each declared NAME is. Discovery must
  // never throw: an unreadable brand file simply declares nothing, and the
  // workspace service reports the real problem.
  let declared = {};
  let customNames = new Set();
  try {
    const brandConfigPath = resolveConfigPath(brandRoot);
    if (brandConfigPath) {
      const raw = JSON5.parse(fs.readFileSync(brandConfigPath, 'utf8'));
      declared = isPlainObject(raw.targets) ? raw.targets : {};
      customNames = new Set(customTargetNames(raw));
    }
  } catch {
    // Unreadable brand config: no declarations to honor
  }

  const targetsDir = path.join(brandRoot, 'targets');
  if (!fs.existsSync(targetsDir)) return [];

  const targets = [];

  for (const entry of fs.readdirSync(targetsDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;

    const targetPath = path.join(targetsDir, entry.name);

    // A custom target has no framework to map to: the brand's own
    // declaration is the whole mapping, and `target` stays null on purpose
    if (customNames.has(entry.name)) {
      targets.push({
        name: entry.name,
        dir: `targets/${entry.name}`,
        path: targetPath,
        target: null,
        custom: true,
        declaredTargets: null,
      });
      continue;
    }

    // The brand's own declaration of this NAME says which framework runs
    // here. Only a dir the brand never names falls through to the
    // dir's own file, and a dir neither names is unmapped.
    const brandType = typeof declared[entry.name]?.type === 'string' ? declared[entry.name].type : null;
    const declaredTargets = brandType ? null : readDeclaredTargets(targetPath);
    const target = brandType || (declaredTargets ? declaredTargets[0] : null);

    targets.push({
      name: entry.name,
      dir: `targets/${entry.name}`,
      path: targetPath,
      target,
      // It decides which verbs the target's framework can serve
      ...kindOf(target, targetPath, { env, environment }),
      declaredTargets,
    });
  }

  return targets;
}

/**
 * A brand's declared targets, each backend with its own kind, one with no folder yet included:
 * discovery names only the folders that are there. As devkit's missingMachineTools() takes them.
 *
 * @param {string} brandRoot - Absolute brand-monorepo root
 * @param {Array<{ name: string, type: string }>} targets - The declared entries
 * @param {object} options
 * @param {object} options.env - The environment each backend's config is resolved in (undefined: process.env)
 * @returns {Array<{ name: string, type: string, projectType?: string }>}
 */
function toolTargets(brandRoot, targets, { env }) {
  return targets.map(({ name, type }) => ({ name, type, ...kindOf(type, path.join(brandRoot, 'targets', name), { env }) }));
}

/**
 * Load a brand: its merged config, enabled targets and target dirs. loadConfig
 * folds the COMPANY layer, so never fold it again here. A config that fails to
 * load does NOT throw: it lands in `configError`, which the workspace service reports.
 * @param {string} brandRoot - Absolute brand-monorepo root
 * @param {object} [options]
 * @param {string} [options.environment] - The overlay to compose: a lane producing a
 *   PRODUCTION artifact names it, and everything else reads the running environment.
 * @param {boolean} [options.record] - `false` skips the machine registry line (a read-only caller).
 * @param {object} [options.env] - The environment the whole load reads (default: process.env).
 * @returns {{ root, id, config, configError, configErrors, enabledTargets, targets, files }}
 */
function loadBrand(brandRoot, options = {}) {
  let loaded = null;
  let configError = null;

  try {
    loaded = loadConfig(brandRoot, undefined, { defaults: DEFAULTS, environment: options.environment, record: options.record, env: options.env });
  } catch (error) {
    configError = error.message;
  }

  let config = loaded ? loaded.config : { ...DEFAULTS, brand: { id: path.basename(brandRoot) } };

  // Template `{ domain }` placeholders from brand.url (omega-manager parity)
  const url = config.brand?.url || '';
  const domain = url.replace(/^https?:\/\//, '');
  if (domain) {
    config = templateObject(config, {
      domain,
      domainDashed: domain.replace(/\./g, '-'),
    });
  }

  return {
    root: brandRoot,
    id: config.brand?.id || path.basename(brandRoot),
    config,
    configError,
    configErrors: loaded ? loaded.errors : [],
    enabledTargets: loaded ? getEnabledTargets(loaded.config) : [],
    targets: discoverTargets(brandRoot, { env: options.env, environment: options.environment }),
    files: loaded ? loaded.files : null,
  };
}

/**
 * Resolve a brand image (brand.images.<key>) to an ABSOLUTE URL for external
 * services (Stripe product images, Chatsy avatars, …). Config stores
 * site-relative paths (served by the web build's static channel — the site
 * itself absolutizes per environment); external surfaces can't resolve a
 * relative path, so join against brand.url. Full URLs pass through.
 * @param {object} brandConfig - merged brand config
 * @param {string} key - images key ('brandmark' | 'social' | ...)
 * @returns {string|null} absolute URL, or null when unresolvable
 */
function absoluteBrandImage(brandConfig, key) {
  const value = brandConfig?.brand?.images?.[key] || null;
  if (!value) return null;
  if (/^https?:\/\//.test(value)) return value;

  const base = String(brandConfig?.brand?.url || '').replace(/\/$/, '');
  return base ? `${base}${value.startsWith('/') ? '' : '/'}${value}` : null;
}

module.exports = { resolveBrandRoot, loadBrand, discoverTargets, toolTargets, absoluteBrandImage };
