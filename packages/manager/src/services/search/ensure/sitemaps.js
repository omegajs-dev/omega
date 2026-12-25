/**
 * Ensure the configured sitemaps are submitted for the domain property.
 *
 * Submits only what's MISSING: Google re-crawls submitted sitemaps on its own.
 * Paths come from `search.providers.searchConsole.sitemapPaths` (default
 * `/sitemap.xml`); brands without a web target have no sitemap to serve and are
 * skipped.
 */
const chalk = require('chalk').default;
const { hasTargetOfType } = require('@omega.js/config');
const { change } = require('../../../lib/change.js');

module.exports = async function ensureSitemaps(context) {
  const { searchConsoleApi: api, brandConfig, brand, domain, serviceData } = context;

  if (brandConfig.search?.providers?.searchConsole?.submitSitemap === false) {
    console.log(chalk.dim('      ⊘ Sitemap submission disabled (search.providers.searchConsole.submitSitemap = false)'));
    return;
  }

  if (!hasTargetOfType(brand.config, 'web')) {
    console.log(chalk.dim('      ⊘ No web target: no sitemap to submit'));
    return;
  }

  const siteUrl = serviceData.propertyUrl;
  if (!siteUrl) {
    console.log(chalk.dim('      ⊘ No Search Console property yet: rerun once the property is verified'));
    return;
  }

  const paths = brandConfig.search?.providers?.searchConsole?.sitemapPaths || ['/sitemap.xml'];
  const wanted = paths.map((path) => `https://${domain}${path}`);

  const submitted = new Set((await api.listSitemaps(siteUrl)).map((sitemap) => sitemap.path));
  const missing = wanted.filter((url) => !submitted.has(url));

  if (missing.length === 0) {
    console.log(`      ${chalk.green('✓')} All ${wanted.length} sitemap(s) submitted`);
    return;
  }

  for (const url of missing) {
    await change(context, {
      what: `submit the sitemap ${url}`,
      write: () => api.submitSitemap(siteUrl, url),
    });
  }
};
