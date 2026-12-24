/**
 * brandRun(root, env, options): what `omega manage` hands every service in the brand at
 * `root`, read from its files afresh, so a second call is the brand's next run: the company
 * it resolves, the merged config, and an env of its own with the `.env` chain loaded.
 */
const { loadEnv, resolveCompany } = require('@omega.js/config');
const { loadBrand } = require('../../src/lib/brand.js');

/**
 * @param {string} root - The brand root
 * @param {Object<string, string>} env - The machine the run is on (companyMachine's `env`), copied
 * @param {object} [options] - The run's own options (`{ dryRun: true }`)
 * @returns {object} The service context, its `options.env` the run's env
 */
function brandRun(root, env, options = {}) {
  const own = { ...env };
  const company = resolveCompany(root, undefined, { env: own });
  loadEnv(root, { environment: 'production', env: own });
  const brand = loadBrand(root, { env: own });

  return {
    brandId: brand.id,
    brandRoot: root,
    companyRoot: company.dir,
    companyConfig: company.config,
    brandConfig: brand.config,
    brand,
    targets: brand.targets,
    options: { ...options, env: own },
  };
}

module.exports = { brandRun };
