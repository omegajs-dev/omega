/**
 * Domain service: points the registrar at Cloudflare, waits until Cloudflare serves the
 * domain, and turns on the mail Cloudflare routes for it. It runs after the edge service,
 * since the zone must exist before its nameservers are known, and even a manual registrar
 * needs CLOUDFLARE_TOKEN to read them. Every later step that needs the domain goes by what
 * this one saw (../edge/lib/run-zone.js).
 *
 * The mailbox provider is asked for, and its MX records are written, by the edge service
 * (docs/manager/domain.md). With `domain.enabled` false, or no registrar, the mail alone runs.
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
const { DOMAIN_PROVIDERS, presencePick, resolveRegistrar, resolveEmailProvider } = require('./lib/providers.js');

module.exports.run = createServiceRunner({
  serviceDir: __dirname,
  // The switch is read here, never by the runner: off, it narrows the service instead of skipping it
  setup: async (context) => {
    const { brandConfig } = context;
    const isOn = () => SERVICE_SWITCHES.domain(brandConfig);

    // Read before the registrar ask: a brand with no domain has no registrar
    const url = (brandConfig.brand?.url || '').replace(/^https?:\/\//, '');
    if (!url) {
      return { skip: true, reason: 'no brand.url configured' };
    }

    const pagesReason = defaultAddressReason(url);
    if (pagesReason) return { skip: true, reason: pagesReason };

    if (isOn()) {
      await resolveConfigValue(context, {
        path: 'domain.providers',
        label: 'Domain registrar',
        disablePath: SERVICE_SWITCHES.domain.path,
        instructions: ['The registrar that holds the domain, so its nameservers can point at Cloudflare.'],
        present: (providers) => chosenProvider(providers) !== null,
        ...presencePick('registrar'),
      });
    }
    const provider = isOn() ? resolveRegistrar(brandConfig) : null;

    // The mail of a subdomain project is its parent brand's, and a zone the edge service leaves alone stays alone
    const domain = getApexDomain(url);
    const routesMail = url === domain && SERVICE_SWITCHES.edge(brandConfig)
      && DOMAIN_PROVIDERS.mailbox[resolveEmailProvider(brandConfig)]?.routing === true;

    if (!provider && !routesMail) {
      return { skip: true, reason: isOn() ? 'no domain.providers.<registrar> configured' : `${SERVICE_SWITCHES.domain.path} = false` };
    }

    // What this brand's domain service owes (the env schema's askedWhen) splits
    // by owner: the edge's Cloudflare token, which the zone lookup needs even
    // for a manual registrar, and the chosen registrar's own credentials
    const owed = [...serviceAskedKeys(brandConfig, 'domain')];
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

    // With no registrar the edge service alone asks for the token
    const { env = process.env } = context.options || {};
    if (!context.cloudflareApi && !env.CLOUDFLARE_TOKEN) {
      return { skip: true, reason: 'no CLOUDFLARE_TOKEN to turn the mail on with' };
    }

    const { api: RegistrarAPI = null } = DOMAIN_PROVIDERS.registrar[provider] || {};
    if (provider) {
      console.log(`    Provider: ${chalk.cyan(provider)}${RegistrarAPI ? '' : chalk.dim(' (manual)')}`);
    }

    // Tests inject fake clients via context.cloudflareApi / context.registrarApi
    const runs = { nameservers: Boolean(provider), 'email-routing': routesMail };
    return {
      cloudflareApi: context.cloudflareApi || new CloudflareAPI({ env }),
      registrarApi: RegistrarAPI ? (context.registrarApi || new RegistrarAPI({ env })) : null,
      domain, // nameservers live on the apex's registrar entry
      provider,
      operations: context.operations.filter(({ name }) => runs[name]),
    };
  },
});
