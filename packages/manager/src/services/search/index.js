/**
 * Search service (`search.providers.searchConsole`): the brand's Search Console
 * domain property (`sc-domain:{domain}` covers every subdomain), verified by a DNS
 * TXT record written through Cloudflare, plus sitemaps and the GA association.
 *
 * It runs after the edge service (the zone must exist for the TXT record) and
 * after analytics (the GA property is what ga-link associates with).
 */
const { defaultAddressReason } = require('@omega.js/config');
const { getApexDomain } = require('@omega.js/config/apex-domain');
const { SERVICE_SWITCHES } = require('@omega.js/config/env-when');
const { serviceInputSpec } = require('../../config.js');
const { googleTokenStorePath } = require('../../lib/google-auth.js');
const { createServiceRunner } = require('../../lib/service-runner.js');
const { requestServiceInput } = require('../../lib/service-input.js');
const { CloudflareAPI } = require('../edge/lib/cloudflare-api.js');
const { GoogleSearchConsoleAPI } = require('./lib/search-console-api.js');

module.exports.run = createServiceRunner({
  serviceDir: __dirname,
  enabled: SERVICE_SWITCHES.search,
  setup: async (context) => {
    const domain = (context.brandConfig.brand?.url || '').replace(/^https?:\/\//, '').replace(/\/$/, '');
    if (!domain) {
      return { skip: true, reason: 'no brand.url configured' };
    }

    const pagesReason = defaultAddressReason(domain);
    if (pagesReason) return { skip: true, reason: pagesReason };

    // The shared setup contract: provide, skip this run, or disable
    // the service for good; a headless run steps aside loudly.
    if (!context.searchConsoleApi) {
      const gate = await requestServiceInput(context, serviceInputSpec('search'));
      if (gate) return gate;
    }

    const apexDomain = getApexDomain(domain);
    const { env = process.env } = context.options || {};

    // Tests inject fake clients via context.searchConsoleApi / context.cloudflareApi.
    // Cloudflare is only needed when the property still has to be DNS-verified;
    // without a token the property operation prints the record to add manually.
    return {
      searchConsoleApi: context.searchConsoleApi || new GoogleSearchConsoleAPI({
        tokenStorePath: googleTokenStorePath(context),
        brandRoot: context.brandRoot,
        companyRoot: context.companyRoot,
        env,
      }),
      cloudflareApi: context.cloudflareApi
        || (env.CLOUDFLARE_TOKEN ? new CloudflareAPI({ env }) : null),
      domain,
      apexDomain,
      propertyUrl: `sc-domain:${domain}`,
    };
  },
});
