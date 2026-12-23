/**
 * Server service: publishes the brand's registry entry to the company server's
 * Firestore at brands/{brand.id}, the registry its parent backend reads for
 * webhook fan-out and cross-brand features.
 *
 * SERVER_SERVICE_ACCOUNT in the .env is a path to that server's service-account
 * JSON, absolute, or relative to the brand root or the company's folder.
 */
const { SERVICE_SWITCHES } = require('@omega.js/config/env-when');

const { serviceInputSpec } = require('../../config.js');
const { createServiceRunner } = require('../../lib/service-runner.js');
const { requestServiceInput } = require('../../lib/service-input.js');
const { FirestoreREST, loadServiceAccount } = require('../../lib/firestore-rest.js');

module.exports.run = createServiceRunner({
  serviceDir: __dirname,
  enabled: SERVICE_SWITCHES.server,
  setup: async (context) => {
    // The shared setup contract: a company-server operator provides the path
    // here; every standalone brand answers Disable once and is never asked again.
    const gate = await requestServiceInput(context, serviceInputSpec('server'));
    if (gate) return gate;

    const { env = process.env } = context.options || {};
    return { db: new FirestoreREST(loadServiceAccount(env.SERVER_SERVICE_ACCOUNT, context)) };
  },
});
