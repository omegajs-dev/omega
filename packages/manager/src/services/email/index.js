/**
 * Email service (`inbound.email.providers.replyify`): syncs the brand's
 * Replyify agent (Gmail filter, baseline + config/replyify.md knowledge) and
 * sets its owner account to the configured plan. Agents live in Replyify's
 * own Firestore, so this is for the Replyify operator. Auth tiers:
 *   1. REPLYIFY_SERVICE_ACCOUNT (.env path to the SA JSON): full create +
 *      manage; a missing agentId plus `templateAgentId` mints the brand's
 *      own agent and writes its id back into omega.json5.
 *   2. REPLYIFY_API_KEY: recognized, product-API management not wired yet.
 *   3. Dashboard: interactive runs paste the agent id back, or Disable
 *      (`replyify.enabled: false`); other runs skip cleanly.
 */
const chalk = require('chalk').default;
const { hasTargetOfType } = require('@omega.js/config');
const { SERVICE_SWITCHES } = require('@omega.js/config/env-when');
const { serviceInputSpec } = require('../../config.js');
const { createServiceRunner } = require('../../lib/service-runner.js');
const { requestServiceInput } = require('../../lib/service-input.js');
const { FirestoreREST, loadServiceAccount } = require('../../lib/firestore-rest.js');
const { createAuthAdmin } = require('../../lib/auth-admin.js');
const { resolveConfigValue, landValue } = require('../../lib/config-flow.js');
const { createProductAsset } = require('../../lib/product-create.js');
const { createPasswordResolver } = require('../account/lib/resolve-password.js');

const REPLYIFY_URL = 'https://replyify.app';

module.exports.run = createServiceRunner({
  serviceDir: __dirname,
  enabled: SERVICE_SWITCHES.email,
  setup: async (context) => {
    const config = context.brandConfig.inbound?.email?.providers?.replyify;

    // A shared agent managed by another brand must not be rewritten here
    if (config?.updateAgentInfo === false) {
      return { skip: true, reason: 'agent managed by another brand (inbound.email.providers.replyify.updateAgentInfo = false)' };
    }

    // The agent answers the brand's support email, which the backend serves
    if (!hasTargetOfType(context.brandConfig, 'backend')) {
      return { skip: true, reason: 'no backend target' };
    }

    // Operator credentials first — create-on-missing needs them before the
    // id resolution. Tests inject fakes via context.replyifyDb/-AuthAdmin.
    let db = context.replyifyDb;
    let authAdmin = context.replyifyAuthAdmin;
    if (!db) {
      const envPath = process.env.REPLYIFY_SERVICE_ACCOUNT;
      if (envPath) {
        const serviceAccount = loadServiceAccount(envPath, context.brandRoot);
        db = new FirestoreREST(serviceAccount);
        authAdmin = createAuthAdmin(serviceAccount);
      }
    }

    const brand = context.brandConfig.brand || {};
    const dryRun = context.options?.dryRun || false;
    let agentId = config?.agentId;

    // 2b create-on-missing: operator SA + a template donor → a missing agent
    // means MINT the brand's own (product user + doc), write the id back,
    // and let the ensures below converge it in this same run.
    if (!agentId && db && authAdmin && config?.templateAgentId && brand.contact?.email) {
      const created = await createProductAsset({
        db,
        authAdmin,
        collection: 'agents',
        templateId: config.templateAgentId,
        email: brand.contact.email,
        resolvePassword: createPasswordResolver({
          brandRoot: context.brandRoot,
          domain: new URL(brand.url || 'https://invalid.test').hostname,
          brand,
          dryRun,
        }),
        dryRun,
        log: (line) => console.log(`      ${line}`),
      });

      if (!created) {
        return { skip: true, reason: 'dry run — agent creation planned (from inbound.email.providers.replyify.templateAgentId)' };
      }

      landValue(context, 'inbound.email.providers.replyify.agentId', created.id);
      console.log(`      ${chalk.green('✓')} inbound.email.providers.replyify.agentId = ${chalk.cyan(created.id)} written to omega.json5`);
      agentId = created.id;
    }

    if (!agentId) {
      agentId = await resolveConfigValue(context, {
        path: 'inbound.email.providers.replyify.agentId',
        label: 'Replyify email agent',
        instructions: [
          `1. Create an account at ${chalk.cyan(REPLYIFY_URL)} (if you haven't already)`,
          `2. Create an email agent for ${chalk.cyan(brand.name || context.brandId)}`,
        ],
        entry: { url: REPLYIFY_URL, message: 'Replyify agent ID:' },
        disablePath: SERVICE_SWITCHES.email.path,
      });
    }
    if (!agentId) {
      return { skip: true, reason: 'no inbound.email.providers.replyify.agentId configured — set inbound.email.providers.replyify.templateAgentId + the operator SA to mint one automatically, create one at https://replyify.app (paste back interactively), or set it in omega.json5' };
    }

    if (!db) {
      if (process.env.REPLYIFY_API_KEY) {
        return {
          skip: true,
          reason: 'REPLYIFY_API_KEY recognized, but product-API management is not wired yet — use the operator SA (REPLYIFY_SERVICE_ACCOUNT) or the dashboard',
        };
      }

      // The shared setup contract (#608): the operator SA is asked for right
      // here — most brands are not the Replyify operator and answer Disable,
      // which retires the ask for good.
      const gate = await requestServiceInput(context, serviceInputSpec('email'));
      if (gate) return gate;
      db = new FirestoreREST(loadServiceAccount(process.env.REPLYIFY_SERVICE_ACCOUNT, context.brandRoot));
    }

    return { db, agentId };
  },
});
