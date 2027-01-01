/**
 * Ensure the brand's Replyify agent has the correct filter + knowledge.
 *
 * Filter = the brand's Gmail query (config/replyify.md's `---filter---` section,
 * or a generated to:(@domain)) ANDed with the baseline exclusions. Knowledge =
 * the packaged baseline + the file's knowledge section. The file is the brand's
 * own, else its company's.
 *
 * Only the fields named here are compared and written, so Replyify-owned ones (owner,
 * id, metadata, other settings) survive. An agent id that points at nothing is an error.
 */
const { join } = require('node:path');
const fs = require('node:fs');
const chalk = require('chalk').default;
const { levelFile, resolvedBrandHost } = require('@omega.js/config');
const { ensureDoc } = require('../../../lib/ensure-doc.js');
const { getBaselineKnowledge, getBaselineFilter } = require('../lib/baseline.js');
const { parseKnowledgeFile } = require('../lib/knowledge-file.js');

/**
 * The default Gmail filter query: everything addressed to the brand's domain
 */
function generateFilterQuery(domain) {
  return `(\n  to:(\n    @${domain}\n  )\n)`;
}

module.exports = async function ensureAgent(context) {
  const { brandConfig, brandRoot, companyRoot, agentId, options } = context;

  const brandName = brandConfig.brand.name;
  const websiteUrl = brandConfig.brand.url;
  const domain = resolvedBrandHost(brandConfig);
  // With no domain the filter would be a bare `@`, and the agent would answer all mail
  if (!domain) throw new Error("no brand.url configured: the agent's mail filter is made from its domain");

  // The filter + knowledge file: the brand's own, else its company's, never the two mixed
  const knowledgeFile = levelFile(join('config', 'replyify.md'), { brandRoot, companyRoot, env: options?.env });
  const rawContent = knowledgeFile ? fs.readFileSync(knowledgeFile.path, 'utf8') : '';
  const brandFile = parseKnowledgeFile(rawContent);

  // Brand filter (file or auto-generated), merged with the baseline exclusions
  const brandFilter = brandFile.filterQuery || generateFilterQuery(domain);
  const filterQuery = `${brandFilter}\nAND\n${getBaselineFilter(brandConfig, domain)}`;

  const baseline = getBaselineKnowledge(brandConfig, domain);
  const knowledge = brandFile.knowledge ? `${baseline}\n\n${brandFile.knowledge}` : baseline;
  console.log(`      ${chalk.dim(`→ Knowledge: ${knowledge.length} chars (baseline + ${brandFile.knowledge.length} from config/replyify.md)`)}`);

  const name = `${brandName} - Customer Service`;

  return ensureDoc(context, {
    path: `agents/${agentId}`,
    label: `the agent ${agentId} (${name})`,
    desired: {
      name,
      settings: {
        filter: { query: filterQuery },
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
      'settings.filter.query',
      'settings.brand.name',
      'settings.brand.about',
      'settings.brand.website',
      'settings.brand.knowledge',
    ],
    missing: `agent ${agentId} not found in Replyify: check inbound.email.providers.replyify.agentId (agents are made at https://replyify.app)`,
  });
};
