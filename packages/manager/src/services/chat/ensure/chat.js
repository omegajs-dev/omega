/**
 * Ensure the brand's Chatsy agent has the correct settings + knowledge: the
 * shared baseline with the brand's values, then config/chatsy.md, the brand's
 * own or its company's.
 *
 * Only the fields named here are compared and written, so Chatsy-owned ones (owner,
 * id, metadata, other settings) survive. Without a brandmark the image field isn't
 * managed. An agent id that points at nothing is an error, never a new orphan document.
 */
const { join } = require('node:path');
const fs = require('node:fs');
const chalk = require('chalk').default;
const { levelFile } = require('@omega.js/config');
const { getBaselineKnowledge } = require('../lib/baseline-knowledge.js');
const { absoluteBrandImage } = require('../../../lib/brand.js');
const { ensureDoc } = require('../../../lib/ensure-doc.js');

module.exports = async function ensureChat(context) {
  const { brandConfig, brandRoot, companyRoot, agentId, options } = context;

  const brandName = brandConfig.brand.name;
  const websiteUrl = brandConfig.brand.url;

  // The knowledge file (plain text, appended after the baseline): the brand's own, else its company's
  const knowledgeFile = levelFile(join('config', 'chatsy.md'), { brandRoot, companyRoot, env: options?.env });
  const brandKnowledge = (knowledgeFile ? fs.readFileSync(knowledgeFile.path, 'utf8') : '')
    .trim()
    .replaceAll('{website}', websiteUrl);

  const baseline = getBaselineKnowledge(brandConfig);
  const knowledge = brandKnowledge ? `${baseline}\n\n${brandKnowledge}` : baseline;
  console.log(`      ${chalk.dim(`→ Knowledge: ${knowledge.length} chars (baseline + ${brandKnowledge.length} from config/chatsy.md)`)}`);

  const image = absoluteBrandImage(brandConfig, 'brandmark');
  const name = `${brandName} Support`;

  return ensureDoc(context, {
    path: `agents/${agentId}`,
    label: `the agent ${agentId} (${name})`,
    desired: {
      name,
      settings: {
        welcomeMessage: `Welcome to the ${brandName} Support chat! How can I help you?`,
        agent: {
          language: 'EN',
          ...(image ? { image } : {}),
        },
        autoTranslate: true,
        brand: {
          name: brandName,
          about: brandConfig.brand.description || '',
          website: websiteUrl,
          knowledge,
        },
      },
    },
    fields: [
      'name',
      'settings.welcomeMessage',
      'settings.agent.language',
      ...(image ? ['settings.agent.image'] : []),
      'settings.autoTranslate',
      'settings.brand.name',
      'settings.brand.about',
      'settings.brand.website',
      'settings.brand.knowledge',
    ],
    missing: `agent ${agentId} not found in Chatsy: check inbound.chat.providers.chatsy.agentId (agents are made at https://chatsy.ai)`,
  });
};
