/**
 * Company/brand hooks: owner-supplied code the frameworks call at named hook
 * points, so company-specific logic (a password formula) lives in the OWNER'S
 * tree. One versioned file per point, its path mirroring the call site:
 * `config/hooks/account/password.js`. The brand root's file wins, else the
 * company tree's, the one inheritance rule. A hook is an ES module whose one
 * default export IS the hook function, read by devkit's `defaultExport`; each
 * call site documents its hook's signature. The why: docs/shared/config.md.
 */

const fs = require('node:fs');
const path = require('node:path');

const { defaultExport } = require('@omega.js/devkit/run-consumer-hook');

const { resolveCompany } = require('./company.js');

// Hook points are code-owned kebab-case path constants ('account/password') —
// enforce the shape so a typo'd or traversal-shaped path fails loudly.
const HOOK_PATH_PATTERN = /^[a-z0-9-]+(\/[a-z0-9-]+)*$/;

/**
 * The candidate file for one hook point under one root.
 */
function hookFile(root, hookPath) {
  return `${path.join(root, 'config', 'hooks', ...hookPath.split('/'))}.js`;
}

/**
 * Resolve a hook point to the file that defines it: the brand root's own
 * `config/hooks/<hookPath>.js`, else the company tree's.
 *
 * @param {string} startRoot - Brand (or standalone-project) root
 * @param {string} hookPath - Call-site-mirroring hook point, e.g. 'account/password'
 * @param {object} [options]
 * @param {object} [options.env] - The env object that names the machine home (default `process.env`)
 * @returns {string|null} Absolute hook file path, or null when neither root defines it
 */
function resolveHook(startRoot, hookPath, { env = process.env } = {}) {
  if (!HOOK_PATH_PATTERN.test(hookPath)) {
    throw new Error(`Invalid hook path ${JSON.stringify(hookPath)} — kebab-case segments joined by '/', e.g. 'account/password'`);
  }

  const brandRoot = path.resolve(startRoot);
  const own = hookFile(brandRoot, hookPath);
  if (fs.existsSync(own)) return own;

  // One relative path, one rule: whatever the child lacks resolves from the
  // company tree at the same place.
  return resolveCompany(brandRoot, undefined, { env }).file(path.relative(brandRoot, own));
}

/**
 * Load a hook point's function. Absent hooks return null (callers fall
 * through to their default behavior); a hook file that exists but is broken
 * (unloadable, or not an ES module whose default export is a function) throws,
 * because an owner who wrote a hook must never get silent fallback.
 *
 * @param {string} startRoot - Brand (or standalone-project) root
 * @param {string} hookPath - Call-site-mirroring hook point, e.g. 'account/password'
 * @param {object} [options]
 * @param {object} [options.env] - See resolveHook
 * @returns {{ fn: Function, file: string }|null}
 */
function loadHook(startRoot, hookPath, { env = process.env } = {}) {
  const file = resolveHook(startRoot, hookPath, { env });
  if (!file) return null;

  let loaded;
  try {
    loaded = require(file);
  } catch (e) {
    throw new Error(`Hook ${hookPath} failed to load (${file}): ${e.message}`);
  }

  return { fn: defaultExport(file, loaded), file };
}

module.exports = { resolveHook, loadHook };
