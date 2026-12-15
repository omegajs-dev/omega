/**
 * AI service: the ONE key per AI provider, asked once. It provisions nothing, so
 * the whole service is the shared setup gate (lib/service-input.js), and
 * preflight never gates a run on these keys.
 *
 * A company-wide key uses the same name, in the company's .env. The service runs
 * before update builds the targets, since their runtime env composes from the
 * brand .env (docs/manager/ai.md).
 */
const { SERVICE_SWITCHES } = require('@omega.js/config/env-when');

const { serviceInputSpec } = require('../../config.js');
const { createServiceRunner } = require('../../lib/service-runner.js');
const { requestServiceInput } = require('../../lib/service-input.js');

module.exports.run = createServiceRunner({
  serviceDir: __dirname,
  enabled: SERVICE_SWITCHES.ai,
  setup: async (context) => {
    const gate = await requestServiceInput(context, serviceInputSpec('ai'));
    if (gate) return gate;

    return {};
  },
});
