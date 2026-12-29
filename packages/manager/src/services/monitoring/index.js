/**
 * Monitoring service (Sentry provider): one team per brand and in it one project per
 * target, a custom one too, both named as Google Analytics names them. A project's DSN
 * lands in targets.<name>.monitoring.providers.sentry.dsn, the key every framework's
 * runtime reads. A DSN is public by design.
 *
 * SENTRY_AUTH_TOKEN must be a PERSONAL auth token: Sentry's "organization
 * tokens" are CI-scoped and cannot create teams or projects. Its scopes are the
 * `permissions` of its env schema row (@omega.js/config).
 */
const { chosenProvider } = require('@omega.js/config');
const { SERVICE_SWITCHES } = require('@omega.js/config/env-when');

const { serviceInputSpec } = require('../../config.js');
const { createServiceRunner } = require('../../lib/service-runner.js');
const { requestServiceInput } = require('../../lib/service-input.js');
const { SentryAPI } = require('./lib/sentry-api.js');

module.exports.run = createServiceRunner({
  serviceDir: __dirname,
  enabled: SERVICE_SWITCHES.monitoring,
  setup: async (context) => {
    const monitoring = context.brandConfig.monitoring;

    if (!monitoring) {
      return { skip: true, reason: 'no monitoring config' };
    }

    const provider = chosenProvider(monitoring.providers);
    if (!provider) {
      return { skip: true, reason: 'no monitoring.providers entry' };
    }
    if (provider !== 'sentry') {
      return { skip: true, reason: `monitoring.providers.${provider} is not a known monitor` };
    }

    if (!context.sentryApi) {
      const gate = await requestServiceInput(context, serviceInputSpec('monitoring'));
      if (gate) return gate;
    }

    return {
      sentryApi: context.sentryApi || new SentryAPI({ env: context.options?.env }),
    };
  },
});
