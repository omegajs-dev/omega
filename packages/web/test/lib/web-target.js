/**
 * The one temp web target a verb suite runs the real web commands in: a fixture
 * brand's config and package.json, plus `extra` files, with @omega.js/web linked
 * into its node_modules as a brand installs it. Beside it, the package's CLI file,
 * the env a suite's child process runs under, and the package's own folders.
 */
const fs = require('node:fs');
const path = require('node:path');
const { writeTree } = require('@omega.js/web/test');
const { FANOUT_ENV, UNMATCHED_ENV } = require('@omega.js/devkit/test/scope');

// The web package, its core layer, its themes, the base theme, and the monorepo it sits in.
const WEB = path.resolve(__dirname, '..', '..');
const CORE_DIR = path.join(WEB, 'core');
const THEMES_DIR = path.join(WEB, 'themes');
const BASE_THEME = path.join(THEMES_DIR, 'base');
const REPO_ROOT = path.resolve(WEB, '..', '..');

// The sibling packages a web build reads: the client (its entry, its built analytics module) and the template kit's source.
const CLIENT_DIR = path.join(REPO_ROOT, 'packages', 'client');
const CLIENT_ENTRY = path.join(CLIENT_DIR, 'src', 'index.js');
const CLIENT_ANALYTICS = path.join(CLIENT_DIR, 'dist', 'modules', 'analytics.js');
const TEMPLATE_KIT_SRC = path.join(REPO_ROOT, 'packages', 'template-kit', 'src');

// The CLI file a suite runs a verb through, as its own process.
const CLI_RUN = path.join(WEB, 'dist', 'cli-run.js');

// What a child must not inherit: the runner's context, a CI flag, an environment name, a run mode, a brand walk's channels.
const DROPPED_ENV = ['CI', 'GITHUB_ACTIONS', 'OMEGA_ENVIRONMENT', 'ENVIRONMENT', 'TEST_EXTENDED_MODE', FANOUT_ENV, UNMATCHED_ENV];

const CONFIG = `{
  brand: { id: 'fixture', name: 'Fixture', url: 'https://fixture.example.com', description: 'A fixture brand.' },
  targets: { web: { type: 'web' } },
}`;
const TARGET_PACKAGE = JSON.stringify({ name: 'fixture-website', private: true, dependencies: { '@omega.js/web': '*' } });

// A target config whose one fault is the retired `payment.processors` key (now
// `payment.providers`): a fatal finding, so a build that reaches the config load stops there.
const RETIRED_KEY_CONFIG = `{
  brand: { id: 'fixture', name: 'Fixture', url: 'https://fixture.example.com' },
  payment: { processors: { stripe: {} } },
  targets: { web: { type: 'web' } },
}`;

/**
 * A fresh temp web target, standing alone, or at `targets/web` of a brand when
 * `brand` is given: then the config and the link sit at the brand root.
 * @param {object} [extra] - More `{ relativePath: content }` files of the target, written over the base ones.
 * @param {string} [prefix] - The temp folder's name prefix.
 * @param {{brand?: object}} [options] - The brand root's own `{ relativePath: content }` files.
 * @returns {string} The target's folder.
 */
function webTarget(extra = {}, prefix = 'omega-web-target-', { brand } = {}) {
  const target = { 'package.json': TARGET_PACKAGE, ...extra };
  const files = brand === undefined
    ? { 'config/omega.json5': CONFIG, ...target }
    : {
      'config/omega.json5': CONFIG,
      'package.json': JSON.stringify({ name: 'fixture-brand', private: true }),
      ...brand,
      ...Object.fromEntries(Object.entries(target).map(([relative, content]) => [`targets/web/${relative}`, content])),
    };
  const dir = writeTree(files, prefix);
  fs.mkdirSync(path.join(dir, 'node_modules', '@omega.js'), { recursive: true });
  fs.symlinkSync(WEB, path.join(dir, 'node_modules', '@omega.js', 'web'), 'dir');
  return brand === undefined ? dir : path.join(dir, 'targets', 'web');
}

/**
 * This process's env for a child: without the NODE_TEST_* runner context and DROPPED_ENV, plus `extra`.
 * @param {object} [extra] - Vars set over the rest.
 * @returns {object}
 */
function childEnv(extra = {}) {
  const kept = Object.entries(process.env).filter(([key]) => !key.startsWith('NODE_TEST') && !DROPPED_ENV.includes(key));
  return { ...Object.fromEntries(kept), ...extra };
}

module.exports = {
  webTarget, childEnv, WEB, CORE_DIR, THEMES_DIR, BASE_THEME, REPO_ROOT, CLIENT_DIR, CLIENT_ENTRY, CLIENT_ANALYTICS, TEMPLATE_KIT_SRC, CLI_RUN, RETIRED_KEY_CONFIG,
};
