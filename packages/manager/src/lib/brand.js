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

// resolveBrandRoot moved into @omega.js/config (cp73c) — the hierarchy walk
// has ONE home there, alongside findBrandRoot and the env cascade.
const { loadConfig, resolveConfigPath, getEnabledTargets, resolveBrandRoot, backendProjectType } = require('@omega.js/config');
const { DEFAULTS, templateObject } = require('../config.js');
const { customTargetNames } = require('./custom-target.js');

// The code on discovery's refusal of the old `apps/` folder shape, for a caller that reads the shape
const APPS_SHAPE = 'OMEGA_APPS_SHAPE';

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
 * Discover the targets under {brandRoot}/targets. A brand still carrying
 * `apps/` fails LOUDLY: walked as a brand with zero targets it would quietly do
 * the wrong thing in every service, and only the one-time migration fixes it.
 *
 * @param {string} brandRoot - Absolute brand-monorepo root
 * @returns {Array<{ name, dir, path, target, projectType, declaredTargets }>} -
 *   One entry per target directory; `target` is null when unmapped (workspace
 *   warns), and `projectType` rides the backend entry only.
 * @throws {Error} when the brand is still on the old `apps/` shape (its `code` is APPS_SHAPE)
 */
function discoverTargets(brandRoot) {
  // The brand file's own raw view, read here (never through loadBrand, which
  // calls US) purely to learn what each declared NAME is. Discovery must
  // never throw: an unreadable brand file simply declares nothing, and the
  // workspace service reports the real problem.
  let declared = {};
  let customNames = new Set();
  // How the backend RUNS (#584): 'firebase' (Cloud Functions) or 'custom'
  // (its own server on a container host). Read from the same raw view, since
  // it steers which verbs the fan-outs may dispatch at that target.
  let backendMode = 'firebase';
  try {
    const brandConfigPath = resolveConfigPath(brandRoot);
    if (brandConfigPath) {
      const raw = JSON5.parse(fs.readFileSync(brandConfigPath, 'utf8'));
      declared = raw.targets && typeof raw.targets === 'object' ? raw.targets : {};
      customNames = new Set(customTargetNames(raw));
      // By TYPE, never by key: the backend may be named anything (#886)
      backendMode = backendProjectType(Object.values(declared).find((target) => target && target.type === 'backend'));
    }
  } catch {
    // Unreadable brand config: no declarations to honor
  }

  const targetsDir = path.join(brandRoot, 'targets');
  if (!fs.existsSync(targetsDir)) {
    if (fs.existsSync(path.join(brandRoot, 'apps'))) {
      throw Object.assign(new Error(
        `${brandRoot} still carries apps/ instead of targets/: `
        + 'run `npx omega manage --migration=targets-rename --execute` once, then `npm install`.',
      ), { code: APPS_SHAPE });
    }

    return [];
  }

  const targets = [];

  for (const entry of fs.readdirSync(targetsDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;

    const targetPath = path.join(targetsDir, entry.name);

    // A custom target (#603) has no framework to map to: the brand's own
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
    // here (#886). Only a dir the brand never names falls through to the
    // dir's own file, and a dir neither names is unmapped.
    const brandType = typeof declared[entry.name]?.type === 'string' ? declared[entry.name].type : null;
    const declaredTargets = brandType ? null : readDeclaredTargets(targetPath);
    const target = brandType || (declaredTargets ? declaredTargets[0] : null);

    targets.push({
      name: entry.name,
      dir: `targets/${entry.name}`,
      path: targetPath,
      target,
      // Backend only: the mode decides which verbs its framework can serve
      // (#584). Every other target has one shape, so it carries no key.
      ...(target === 'backend' ? { projectType: backendMode } : {}),
      declaredTargets,
    });
  }

  return targets;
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
    targets: discoverTargets(brandRoot),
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

module.exports = { resolveBrandRoot, loadBrand, discoverTargets, absoluteBrandImage, APPS_SHAPE };
