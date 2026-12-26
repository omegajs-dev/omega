/**
 * The website of a brand of the suite's own, as `omega build` renders it: the brand's config
 * file, and its company's when it has one, written to a scratch folder, read by the real
 * loader and rendered by the real engine. Each is built once in a process and only read.
 */
const fs = require('node:fs');
const path = require('node:path');
const { ownEnv, writeTree } = require('@omega.js/web/test');

const { loadSiteData } = require('../../dist/consumer.js');
const { recordBrand } = require('../../dist/vendor/config/index.js');
const { buildSite } = require('./build.js');

const COMPANY = { id: 'parentco', name: 'ParentCo', url: 'https://parentco.test' };

const sites = new Map();

async function build({ config, company, files }) {
  const web = path.join('brand', 'targets', 'web');
  const root = writeTree({
    'brand/config/omega.json5': JSON.stringify(company ? { ...config, company: { id: COMPANY.id } } : config),
    ...(company && {
      'parent/config/omega.json5': JSON.stringify({ brand: COMPANY, company: { id: 'self' } }),
      'parent/company/config/omega.json5': JSON.stringify(company),
    }),
    ...Object.fromEntries(Object.entries(files).map(([file, text]) => [path.join(web, 'src', file), text])),
  }, 'omega-brand-site-');
  const src = path.join(root, web, 'src');
  fs.mkdirSync(src, { recursive: true });

  const env = ownEnv({ OMEGA_HOME: path.join(root, 'home') });
  if (company) recordBrand({ ...COMPANY, root: path.join(root, 'parent') }, { env });

  return buildSite(src, loadSiteData(path.join(root, web), { environment: 'production', env }), { environment: 'production' }, 'brand-site');
}

/**
 * @param {object} config - The brand's `config/omega.json5`, its website the target `web`.
 * @param {object} [options]
 * @param {object} [options.company] - Its company's shared config; no company without one.
 * @param {Object<string, string>} [options.files] - The website's own files, by their path under `src/`.
 * @returns {Promise<Map<string, string>>} Each page it ships by its address, `/build.js` beside them.
 */
function brandSite(config, { company = null, files = {} } = {}) {
  const key = JSON.stringify([config, company, files]);
  if (!sites.has(key)) sites.set(key, build({ config, company, files }));
  return sites.get(key);
}

module.exports = { brandSite };
