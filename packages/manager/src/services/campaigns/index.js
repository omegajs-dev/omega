/**
 * Campaigns service (SendGrid provider): the brand's email-marketing infrastructure. Domain
 * authentication (DKIM/SPF CNAMEs via Cloudflare), link branding for the emailurl host
 * (validated, then the CNAME flips proxied), a verified sender per backend sender for Single
 * Sends, the marketing list, and @omega.js/backend's unsubscribe groups, custom fields and
 * segments (from its SSOT) and account-global Event Webhook (at the parent backend's forwarder).
 *
 * Runs after cloudflare (its zone takes the DKIM records). One SendGrid account per brand-or-company,
 * which sibling brands may share. Auth: SENDGRID_API_KEY in the brand .env, a clean skip without it;
 * the webhook also needs OMEGA_WEBHOOK_KEY, OMEGA's own key, which the setup MINTS.
 * With marketing.campaigns.enabled false, only ACCOUNT_EMAIL_OPERATIONS run.
 */
const { chosenProvider, defaultAddressReason, emailProviderForRole } = require('@omega.js/config');
const { getApexDomain } = require('@omega.js/config/apex-domain');
const { SERVICE_SWITCHES } = require('@omega.js/config/env-when');

const { serviceInputSpec } = require('../../config.js');
const { createServiceRunner } = require('../../lib/service-runner.js');
const { requestServiceInput } = require('../../lib/service-input.js');
const { CloudflareAPI } = require('../edge/lib/cloudflare-api.js');
const { SendGridAPI } = require('./lib/sendgrid-api.js');

// What account and payment email needs too, so it runs with marketing switched off
const ACCOUNT_EMAIL_OPERATIONS = ['domain-auth', 'link-branding', 'unsubscribe-groups'];

module.exports.run = createServiceRunner({
  serviceDir: __dirname,
  // The switch is read here, never by the runner: off, it narrows the service instead of skipping it
  setup: async (context) => {
    const { env = process.env } = context.options || {};
    const { id, envKey } = emailProviderForRole('campaigns');
    const campaigns = context.brandConfig.marketing?.campaigns || {};
    const marketing = SERVICE_SWITCHES.campaigns(context.brandConfig);

    // Off and with no key it asks for none: "Disable" on that ask writes this very switch
    if (!marketing && !context.sendgridApi && !env[envKey]) {
      return { skip: true, reason: `${SERVICE_SWITCHES.campaigns.path} = false, and no ${envKey} for account email` };
    }

    // The vendor is a KEY under marketing.campaigns.providers: no
    // entry means none chosen and this service skips.
    const provider = chosenProvider(campaigns.providers);
    if (!provider) {
      return { skip: true, reason: 'no marketing.campaigns.providers entry' };
    }
    if (provider !== id) {
      return { skip: true, reason: `marketing.campaigns.providers.${provider} is not a known email-marketing provider` };
    }

    const domain = (context.brandConfig.brand?.url || '').replace(/^https?:\/\//, '').replace(/\/$/, '');
    if (!domain) {
      return { skip: true, reason: 'no brand.url configured' };
    }

    const pagesReason = defaultAddressReason(domain);
    if (pagesReason) return { skip: true, reason: pagesReason };

    if (!context.sendgridApi) {
      const gate = await requestServiceInput(context, serviceInputSpec('campaigns', { names: [envKey] }));
      if (gate) return gate;
    }

    // The webhook key is OMEGA's OWN: the shared helper mints it in
    // place when this service runs before the workspace one did, so the
    // webhook operation, which runs for marketing alone, can read it unconditionally.
    if (marketing) {
      const webhookKeyGate = await requestServiceInput(context, serviceInputSpec('campaigns', { names: ['OMEGA_WEBHOOK_KEY'] }));
      if (webhookKeyGate) return webhookKeyGate;
    }

    // Tests inject fake clients via context. No Cloudflare token is survivable:
    // domain-auth prints the records to add by hand, and link-branding the
    // manual proxy flip.
    return {
      operations: marketing
        ? context.operations
        : context.operations.filter((op) => ACCOUNT_EMAIL_OPERATIONS.includes(op.name)),
      sendgridApi: context.sendgridApi || new SendGridAPI({ env }),
      cloudflareApi: context.cloudflareApi
        || (env.CLOUDFLARE_TOKEN ? new CloudflareAPI({ env }) : null),
      domain,
      apexDomain: getApexDomain(domain),
      // A subdomain project's apex records belong to the PARENT brand's walk
      // (the same line the edge service draws) — link-branding skips on it.
      isSubdomainProject: domain !== getApexDomain(domain),
    };
  },
});
