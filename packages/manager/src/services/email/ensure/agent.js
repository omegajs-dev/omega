/**
 * Ensure the brand's Replyify agent has the correct filter + knowledge.
 *
 * Filter = the brand's Gmail query (config/replyify.md's `---filter---` section,
 * or a generated to:(@domain)) ANDed with the baseline exclusions. Knowledge =
 * the packaged baseline + the file's knowledge section. The file is the brand's
 * own, else its company's.
 *
 * Patched with a leaf mask, so Replyify-owned fields (owner, id, metadata, other
 * settings) survive. An agent id that points at nothing is an error, never a new
 * orphan document.
 */
const { join } = require('node:path');
const fs = require('node:fs');
const chalk = require('chalk').default;
const { levelFile } = require('@omega.js/config');
const { getBaselineKnowledge, getBaselineFilter } = require('../lib/baseline.js');
const { parseKnowledgeFile } = require('../lib/knowledge-file.js');

function extractDomain(websiteUrl) {
  return websiteUrl.replace(/^https?:\/\//, '').replace(/\/.*$/, '');
}

/**
 * The default Gmail filter query — everything addressed to the brand's domain
 */
function generateFilterQuery(domain) {
  return `(\n  to:(\n    @${domain}\n  )\n)`;
}

module.exports = async function ensureAgent(context) {
  const { brandConfig, brandRoot, companyRoot, db, agentId, options } = context;
  const dryRun = options?.dryRun || false;

  const brandName = brandConfig.brand.name;
  const websiteUrl = brandConfig.brand.url;
  const domain = extractDomain(websiteUrl);

  // The filter + knowledge file: the brand's own, else its company's, never the two mixed
  const knowledgeFile = levelFile(join('config', 'replyify.md'), { brandRoot, companyRoot, env: options?.env });
  const rawContent = knowledgeFile ? fs.readFileSync(knowledgeFile.path, 'utf8') : '';
  const brandFile = parseKnowledgeFile(rawContent);

  // Brand filter (file or auto-generated), merged with the baseline exclusions
  const brandFilter = brandFile.filterQuery || generateFilterQuery(domain);
  const filterQuery = `${brandFilter}\nAND\n${getBaselineFilter(brandConfig, domain)}`;

  const baseline = getBaselineKnowledge(brandConfig, domain);
  const knowledge = brandFile.knowledge ? `${baseline}\n\n${brandFile.knowledge}` : baseline;

  const desired = {
    name: `${brandName} - Customer Service`,
    settings: {
      filter: { query: filterQuery },
      brand: {
        name: brandName,
        about: brandConfig.brand.description || '',
        website: websiteUrl,
        knowledge,
      },
    },
  };

  const fieldPaths = [
    'name',
    'settings.filter.query',
    'settings.brand.name',
    'settings.brand.about',
    'settings.brand.website',
    'settings.brand.knowledge',
  ];

  const agent = await db.getDoc(`agents/${agentId}`);

  if (!agent) {
    console.log(`      ${chalk.red('✗')} Agent ${chalk.cyan(agentId)} not found in Replyify: check inbound.email.providers.replyify.agentId (agents are created at ${chalk.cyan('https://replyify.app')})`);
    return { status: 'error', error: `agent ${agentId} not found` };
  }

  const settings = agent.settings || {};
  const drifted = agent.name !== desired.name
    || settings.filter?.query !== filterQuery
    || settings.brand?.name !== brandName
    || settings.brand?.about !== desired.settings.brand.about
    || settings.brand?.website !== websiteUrl
    || settings.brand?.knowledge !== knowledge;

  if (!drifted) {
    console.log(`      ${chalk.green('✓')} Agent ${chalk.dim(agentId)} in sync ${chalk.dim(`(${desired.name})`)}`);
    console.log(`        ${chalk.dim(`Knowledge: ${knowledge.length} chars (baseline + ${brandFile.knowledge.length} from config/replyify.md)`)}`);
    return { state: { agentId }, output: { agent: { synced: true } } };
  }

  if (dryRun) {
    console.log(`      ${chalk.yellow('[DRY RUN]')} Would update agent ${chalk.cyan(agentId)} ${chalk.dim(`(${desired.name}, ${knowledge.length} chars knowledge)`)}`);
    return { output: { agent: { planned: 'update' } } };
  }

  await db.patchDoc(`agents/${agentId}`, desired, fieldPaths);

  console.log(`      ${chalk.green('✓')} Agent ${chalk.dim(agentId)} updated ${chalk.dim(`(${desired.name})`)}`);
  console.log(`        ${chalk.dim(`Knowledge: ${knowledge.length} chars (baseline + ${brandFile.knowledge.length} from config/replyify.md)`)}`);

  return { state: { agentId }, output: { agent: { updated: true } } };
};
