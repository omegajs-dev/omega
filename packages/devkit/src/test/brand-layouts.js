/**
 * brandIn(layout, options): a brand outside this repo with one framework of omega's, laid out in each
 * way a brand can have it, for a suite that asks which copy of the client a build takes.
 * clientsIn(files) reads the answer from what the build wrote. Built on `writeLinkedTree` and `packedBrand`.
 */

const fs = require('node:fs');
const path = require('node:path');
const jetpack = require('fs-jetpack');
const { resolvePackageRealDir } = require('../installed-package.js');
const { packedBrand } = require('./packed-brand.js');
const { writeLinkedTree } = require('./write-tree.js');

const CLIENT = '@omega.js/client';

/** Each layout, as a case names the brand it is about. */
const BRAND_LAYOUTS = {
  linked: 'linked to a local omega, no client of its own',
  npm: 'on packages from npm',
  twoVersions: 'on packages from npm, another version of the client at its root',
};

/** An entry of the brand's own that imports the form manager, and keeps it in the bundle. */
const FORM_ENTRY = `import { FormManager } from '${CLIENT}/modules/form-manager.js';
globalThis.FormManager = FormManager;
export default () => {};
`;

// The client at the root of a brand that holds another version of it than its framework does.
const OTHER_CLIENT = {
  'package.json': JSON.stringify({ name: CLIENT, version: '0.0.1', exports: { './modules/*': './dist/modules/*' } }),
  'dist/modules/form-manager.js': 'export class FormManager {}\n',
};

/**
 * Lay the brand out.
 * @param {string} layout - A key of `BRAND_LAYOUTS`.
 * @param {object} options
 * @param {string} options.framework - The framework package's folder in this repo, its `dist/` prepared.
 * @param {Object<string, string>} options.files - The brand's own, relative path to contents.
 * @param {string} options.prefix - The scratch folder's name prefix.
 * @returns {{root: string, framework: string, client: string}} The brand, the framework's folder as the
 *   brand has it, and the client that is the framework's own. The kit removes the brand at exit.
 */
function brandIn(layout, { framework, files, prefix }) {
  if (!Object.hasOwn(BRAND_LAYOUTS, layout)) throw new Error(`brandIn: no layout "${layout}", only ${Object.keys(BRAND_LAYOUTS).join(', ')}`);
  const { name } = JSON.parse(fs.readFileSync(path.join(framework, 'package.json'), 'utf8'));
  const client = resolvePackageRealDir(CLIENT, framework);

  if (layout === 'linked') return { root: writeLinkedTree(files, prefix, { [name]: framework }), framework, client };

  const root = packedBrand(files, prefix, [framework, client]);
  const installed = { framework: path.join(root, 'node_modules', name), client: path.join(root, 'node_modules', CLIENT) };
  if (layout === 'npm') return { root, ...installed };

  // npm nests the framework's copy where the root is taken
  const nested = path.join(installed.framework, 'node_modules', CLIENT);
  fs.mkdirSync(path.dirname(nested), { recursive: true });
  fs.renameSync(installed.client, nested);
  for (const [relative, contents] of Object.entries(OTHER_CLIENT)) jetpack.write(path.join(installed.client, relative), contents);
  return { root, framework: installed.framework, client: nested };
}

/**
 * The client packages some built files hold modules of, each once, by the files' source maps.
 * @param {string[]} files - The built scripts, each with its map beside it.
 * @returns {string[]} The packages' folders.
 */
function clientsIn(files) {
  const homes = files.flatMap((file) => {
    const { sources } = JSON.parse(fs.readFileSync(`${file}.map`, 'utf8'));
    return sources.map((source) => path.resolve(path.dirname(file), source).match(/^(.*[\\/]client)[\\/]dist[\\/]/)?.[1]);
  });
  return [...new Set(homes.filter(Boolean))];
}

module.exports = { brandIn, clientsIn, BRAND_LAYOUTS, FORM_ENTRY };
