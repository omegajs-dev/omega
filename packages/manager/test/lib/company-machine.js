/**
 * companyMachine(layer): a machine of the case's own with one company on it, the
 * parent brand's repo holding the `company/` tree its brands inherit from, and
 * the registry line a brand's `company: { id: 'fixture-co' }` resolves through.
 */
const path = require('node:path');
const { mkTmp, writeTree } = require('@omega.js/devkit/test');
const { recordBrand } = require('@omega.js/config');

const COMPANY = { id: 'fixture-co', name: 'Fixture Co', url: 'https://fixtureco.com' };

/**
 * @param {string} [layer] - The text of `company/config/omega.json5`, what every brand of the company inherits
 * @param {object} [options]
 * @param {Object<string, string>} [options.files] - More files of the parent's repo, by relative path
 * @param {Object<string, string>} [options.base] - The env the answer copies (default: process.env)
 * @returns {{ env: Object<string, string>, companyRoot: string }} The env that names this machine, and the company tree
 */
function companyMachine(layer = '{}', { files = {}, base = process.env } = {}) {
  const root = writeTree({
    'config/omega.json5': `{ brand: ${JSON.stringify(COMPANY)}, company: { id: 'self' } }`,
    'company/config/omega.json5': layer,
    ...files,
  }, 'omega-company-machine-');
  const env = { ...base, OMEGA_HOME: mkTmp('omega-company-home-') };
  recordBrand({ ...COMPANY, root }, { env });

  return { env, companyRoot: path.join(root, 'company') };
}

module.exports = { companyMachine };
