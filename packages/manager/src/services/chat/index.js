/**
 * Chat service (`inbound.chat.providers.chatsy`): syncs the brand's Chatsy
 * agent (settings, baseline + config/chatsy.md knowledge, generated pricing)
 * and sets its owner account to the configured plan. Agents live in Chatsy's
 * own Firestore, so this is for the Chatsy operator. Auth tiers:
 *   1. CHATSY_SERVICE_ACCOUNT (.env path to the SA JSON): full create +
 *      manage; a missing agentId plus `templateAgentId` mints the brand's
 *      own agent and writes its id back into omega.json5.
 *   2. CHATSY_API_KEY: recognized, product-API management not wired yet.
 *   3. Dashboard: interactive runs paste the agent id back, or Disable
 *      (`chatsy.enabled: false`); other runs skip cleanly.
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

const CHATSY_URL = 'https://chatsy.ai';

module.exports.run = createServiceRunner({
  serviceDir: __dirname,
  enabled: SERVICE_SWITCHES.chat,
  setup: async (context) => {
    const config = context.brandConfig.inbound?.chat?.providers?.chatsy;

    // A shared agent managed by another brand must not be rewritten here
    if (config?.updateAgentInfo === false) {
      return { skip: true, reason: 'agent managed by another brand (inbound.chat.providers.chatsy.updateAgentInfo = false)' };
    }

    // The chat widget lives on the brand's website
    if (!hasTargetOfType(context.brandConfig, 'web')) {
      return { skip: true, reason: 'no web target' };
    }

    // Operator credentials first — create-on-missing needs them before the
    // id resolution. Tests inject fakes via context.chatsyDb/-AuthAdmin.
    let db = context.chatsyDb;
    let authAdmin = context.chatsyAuthAdmin;
    if (!db) {
      const envPath = process.env.CHATSY_SERVICE_ACCOUNT;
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
        return { skip: true, reason: 'dry run — agent creation planned (from inbound.chat.providers.chatsy.templateAgentId)' };
      }

      landValue(context, 'inbound.chat.providers.chatsy.agentId', created.id);
      console.log(`      ${chalk.green('✓')} inbound.chat.providers.chatsy.agentId = ${chalk.cyan(created.id)} written to omega.json5`);
      agentId = created.id;
    }

    if (!agentId) {
      agentId = await resolveConfigValue(context, {
        path: 'inbound.chat.providers.chatsy.agentId',
        label: 'Chatsy chat agent',
        instructions: [
          `1. Create an account at ${chalk.cyan(CHATSY_URL)} (if you haven't already)`,
          `2. Create a chat agent for ${chalk.cyan(brand.name || context.brandId)}`,
        ],
        entry: { url: CHATSY_URL, message: 'Chatsy agent ID:' },
        disablePath: SERVICE_SWITCHES.chat.path,
      });
    }
    if (!agentId) {
      return { skip: true, reason: 'no inbound.chat.providers.chatsy.agentId configured — set inbound.chat.providers.chatsy.templateAgentId + the operator SA to mint one automatically, create one at https://chatsy.ai (paste back interactively), or set it in omega.json5' };
    }

    if (!db) {
      if (process.env.CHATSY_API_KEY) {
        return {
          skip: true,
          reason: 'CHATSY_API_KEY recognized, but product-API management is not wired yet — use the operator SA (CHATSY_SERVICE_ACCOUNT) or the dashboard',
        };
      }

      // The shared setup contract (#608): the operator SA is asked for right
      // here — most brands are not the Chatsy operator and answer Disable,
      // which retires the ask for good.
      const gate = await requestServiceInput(context, serviceInputSpec('chat'));
      if (gate) return gate;
      db = new FirestoreREST(loadServiceAccount(process.env.CHATSY_SERVICE_ACCOUNT, context.brandRoot));
    }

    return { db, agentId };
  },
});
