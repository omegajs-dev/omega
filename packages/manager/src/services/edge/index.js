/**
 * Edge service: reconciles the brand's zone to `edge.providers.cloudflare`
 * in omega.json5: zone, DNS records, zone settings, rulesets
 * (cache/redirect/configuration/response-headers/security/managed-transforms), the rule
 * of the brand's edge key, speed tests, Web Analytics, and workers. The mail Cloudflare
 * routes is the domain service's, once the zone is active. Every handler follows
 * read → diff → write (Cloudflare requires current state before patching) and caches its
 * read step to .omega/cache/cloudflare/{op}.json.
 * Auth: CLOUDFLARE_TOKEN in the `.env` cascade. No token → the service skips.
 * Subdomain projects (brand.url not an apex) use the parent zone and run only zone,
 * dns-records and rules-request-headers; zone-level settings belong to the parent brand.
 */
const chalk = require('chalk').default;
const { defaultAddressReason } = require('@omega.js/config');
const { getApexDomain } = require('@omega.js/config/apex-domain');
const { SERVICE_SWITCHES } = require('@omega.js/config/env-when');
const { serviceInputSpec } = require('../../config.js');
const { createServiceRunner } = require('../../lib/service-runner.js');
const { CloudflareAPI } = require('./lib/cloudflare-api.js');
const { runZone } = require('./lib/run-zone.js');
const { requestServiceInput } = require('../../lib/service-input.js');
const { askEmailProvider } = require('./lib/email-asks.js');

// Operations allowed for subdomain projects (zone-level settings are skipped): each touches
// the project's own records and rule alone
const SUBDOMAIN_OPERATIONS = new Set(['zone', 'dns-records', 'rules-request-headers']);

module.exports.run = createServiceRunner({
  serviceDir: __dirname,
  enabled: SERVICE_SWITCHES.edge,
  setup: async (context) => {
    // Read before the token ask: a brand with no domain has no use for one
    const domain = (context.brandConfig.brand?.url || '').replace(/^https?:\/\//, '');
    if (!domain) {
      return { skip: true, reason: 'no brand.url configured' };
    }

    const pagesReason = defaultAddressReason(domain);
    if (pagesReason) return { skip: true, reason: pagesReason };

    if (!context.cloudflareApi) {
      const gate = await requestServiceInput(context, serviceInputSpec('edge'));
      if (gate) return gate;
    }

    // Tests inject a fake client via context.cloudflareApi
    const api = context.cloudflareApi || new CloudflareAPI({ env: context.options?.env });

    const apexDomain = getApexDomain(domain);
    const isSubdomainProject = domain !== apexDomain;
    const zoneDomain = apexDomain;

    // Asked before any op, so dns-records reads the pick on this walk
    if (!isSubdomainProject) {
      await askEmailProvider(context);
    }

    const zone = await runZone({ ...context, cloudflareApi: api }, zoneDomain);

    if (isSubdomainProject) {
      console.log(`    Subdomain project detected: ${chalk.cyan(domain)}`);
      console.log(`    Using parent zone: ${chalk.cyan(zoneDomain)}`);
    }

    const filteredOperations = isSubdomainProject
      ? context.operations.filter((op) => SUBDOMAIN_OPERATIONS.has(op.name))
      : context.operations;

    return {
      cloudflareApi: api,
      domain,           // Full domain (e.g. app.mybrand.com)
      zoneDomain,       // Apex/zone domain (e.g. mybrand.com)
      isSubdomainProject,
      zoneId: zone?.id || null,
      zone,
      operations: filteredOperations,
    };
  },
});
