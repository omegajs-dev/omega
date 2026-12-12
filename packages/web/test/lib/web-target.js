/**
 * The one temp web target a verb suite runs the real web commands in: a fixture
 * brand's config and package.json, plus `extra` files, with @omega.js/web linked
 * into its node_modules as a brand installs it. Beside it, the package's CLI file
 * and the package's own folders.
 */
const path = require('node:path');
const { writeLinkedTree } = require('@omega.js/web/test');
const { resolveClientEntry } = require('../../dist/paths.js');

// The web package, its core layer, its themes and the base theme.
const WEB = path.resolve(__dirname, '..', '..');
const CORE_DIR = path.join(WEB, 'core');
const THEMES_DIR = path.join(WEB, 'themes');
const BASE_THEME = path.join(THEMES_DIR, 'base');

// What a web build reads beside itself, as an install has it: the client package
// web depends on (its folder and the entry a build resolves) and the template
// kit vendored into web's dist.
const CLIENT_DIR = path.dirname(require.resolve('@omega.js/client/package.json'));
const CLIENT_ENTRY = resolveClientEntry();
const TEMPLATE_KIT = path.join(WEB, 'dist', 'vendor', 'template-kit');

// The CLI file a suite runs a verb through, as its own process.
const CLI_RUN = path.join(WEB, 'dist', 'cli-run.js');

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
  const dir = writeLinkedTree(files, prefix, { '@omega.js/web': WEB });
  return brand === undefined ? dir : path.join(dir, 'targets', 'web');
}

module.exports = {
  webTarget, WEB, CORE_DIR, THEMES_DIR, BASE_THEME, CLIENT_DIR, CLIENT_ENTRY, TEMPLATE_KIT, CLI_RUN, RETIRED_KEY_CONFIG,
};
