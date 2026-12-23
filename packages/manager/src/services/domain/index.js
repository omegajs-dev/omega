/**
 * Domain service: points the registrar at Cloudflare. It runs after the edge
 * service, since the zone must exist before its nameservers are known, and even
 * a manual registrar needs CLOUDFLARE_TOKEN to read them.
 *
 * It owns only the registrar side: the email half of `domain` config is the edge
 * service's (docs/manager/domain.md).
 */
const chalk = require('chalk').default;
const { serviceAskedKeys, envSchemaEntry, chosenProvider, defaultAddressReason } = require('@omega.js/config');
const { getApexDomain } = require('@omega.js/config/apex-domain');
const { SERVICE_SWITCHES } = require('@omega.js/config/env-when');
const { serviceInputSpec } = require('../../config.js');
const { createServiceRunner } = require('../../lib/service-runner.js');
const { requestServiceInput } = require('../../lib/service-input.js');
const { resolveConfigValue } = require('../../lib/config-flow.js');
const { CloudflareAPI } = require('../edge/lib/cloudflare-api.js');
const { DOMAIN_PROVIDERS, presencePick, resolveRegistrar } = require('./lib/providers.js');

module.exports.run = createServiceRunner({
  serviceDir: __dirname,
  enabled: SERVICE_SWITCHES.domain,
  setup: async (context) => {
    // Read before the registrar ask: a brand with no domain has no registrar
    const url = (context.brandConfig.brand?.url || '').replace(/^https?:\/\//, '');
    if (!url) {
      return { skip: true, reason: 'no brand.url configured' };
    }

    const pagesReason = defaultAddressReason(url);
    if (pagesReason) return { skip: true, reason: pagesReason };

    await resolveConfigValue(context, {
      path: 'domain.providers',
      label: 'Domain registrar',
      disablePath: SERVICE_SWITCHES.domain.path,
      instructions: ['The registrar that holds the domain, so its nameservers can point at Cloudflare.'],
      present: (providers) => chosenProvider(providers) !== null,
      ...presencePick('registrar'),
    });

    const provider = resolveRegistrar(context.brandConfig);
    if (!provider) {
      return { skip: true, reason: 'no domain.providers.<registrar> configured' };
    }

    // What this brand's domain service owes (the env schema's askedWhen) splits
    // by owner: the edge's Cloudflare token, which the zone lookup needs even
    // for a manual registrar, and the chosen registrar's own credentials
    const owed = [...serviceAskedKeys(context.brandConfig, 'domain')];
    const registrarKeys = owed.filter((key) => envSchemaEntry(key).owner === 'domain');
    const zoneKeys = owed.filter((key) => !registrarKeys.includes(key));

    if (zoneKeys.length > 0 && !context.cloudflareApi) {
      const gate = await requestServiceInput(context, serviceInputSpec('domain', { names: zoneKeys }));
      if (gate) return gate;
    }
    if (registrarKeys.length > 0 && !context.registrarApi) {
      const gate = await requestServiceInput(context, serviceInputSpec('domain', { names: registrarKeys }));
      if (gate) return gate;
    }

    const { api: RegistrarAPI = null } = DOMAIN_PROVIDERS.registrar[provider] || {};

    console.log(`    Provider: ${chalk.cyan(provider)}${RegistrarAPI ? '' : chalk.dim(' (manual)')}`);

    // Tests inject fake clients via context.cloudflareApi / context.registrarApi
    const { env } = context.options || {};
    return {
      cloudflareApi: context.cloudflareApi || new CloudflareAPI({ env }),
      registrarApi: RegistrarAPI ? (context.registrarApi || new RegistrarAPI({ env })) : null,
      domain: getApexDomain(url), // nameservers live on the apex's registrar entry
      provider,
    };
  },
});
