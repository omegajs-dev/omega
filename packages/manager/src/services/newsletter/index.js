/**
 * Newsletter service (Beehiiv provider): the brand's publication, its custom
 * fields and segments, and its webhook, pointed at the parent backend.
 *
 * Beehiiv has no API to create a publication or a segment. A missing publication
 * prints the values to copy, and a missing segment its conditions; a terminal run
 * offers to create segments by driving the dashboard (lib/segment-automation.js).
 * See docs/manager/newsletter.md.
 */
const { emailProviderForRole } = require('@omega.js/config');
const { SERVICE_SWITCHES, emailRoleOn } = require('@omega.js/config/env-when');

const { serviceInputSpec } = require('../../config.js');
const { createServiceRunner } = require('../../lib/service-runner.js');
const { requestServiceInput } = require('../../lib/service-input.js');
const { BeehiivAPI } = require('./lib/beehiiv-api.js');

module.exports.run = createServiceRunner({
  serviceDir: __dirname,
  enabled: SERVICE_SWITCHES.newsletter,
  setup: async (context) => {
    // The vendor is a KEY under marketing.newsletter.providers, read by the backend's own rule
    const newsletterOn = emailRoleOn('newsletter');
    if (!newsletterOn(context.brandConfig)) {
      return { skip: true, reason: newsletterOn.offLine(context.brandConfig) };
    }

    const domain = (context.brandConfig.brand?.url || '').replace(/^https?:\/\//, '').replace(/\/$/, '');
    if (!domain) {
      return { skip: true, reason: 'no brand.url configured' };
    }

    if (!context.beehiivApi) {
      const gate = await requestServiceInput(context, serviceInputSpec('newsletter', { names: [emailProviderForRole('newsletter').envKey] }));
      if (gate) return gate;
    }

    // The webhook key is OMEGA's OWN: the shared helper mints it in
    // place when this service runs before the workspace one did, so the
    // webhook operation can read it unconditionally.
    const webhookKeyGate = await requestServiceInput(context, serviceInputSpec('newsletter', { names: ['OMEGA_WEBHOOK_KEY'] }));
    if (webhookKeyGate) return webhookKeyGate;

    // Tests inject a fake client via context.beehiivApi
    return {
      beehiivApi: context.beehiivApi || new BeehiivAPI({ env: context.options?.env }),
      domain,
    };
  },
});
