/**
 * Ensure the brand's Beehiiv publication is configured and accessible.
 *
 * Resolution: marketing.newsletter.providers.beehiiv.publicationId from
 * config → auto-match by brand name/id across the account's publications.
 * Publications can't be created via API — when nothing matches, the exact
 * values to copy into the dashboard are printed, and interactive runs open
 * the create page and poll until the new publication auto-matches;
 * non-interactive/dry runs warn instead. The resolved id is written back
 * into omega.json5 (marketing.newsletter.providers.beehiiv.publicationId —
 * comment-preserving), its ONE authoritative home.
 */
const chalk = require('chalk').default;
const { openBrowserAndPoll } = require('@omega.js/devkit/flows');
const { writeBrandConfig } = require('../../../lib/config-write.js');
const { canPrompt, finishWith } = require('../../../lib/run-gates.js');

const CREATE_URL = 'https://app.beehiiv.com/settings/workspace/overview?create_publication=true';

module.exports = async function ensurePublication(context) {
  const { beehiivApi: api, brandConfig } = context;

  const brandName = brandConfig.brand?.name || '';
  const brandId = brandConfig.brand?.id || '';
  const configuredId = brandConfig.marketing?.newsletter?.providers?.beehiiv?.publicationId;

  // 1. Configured id — verify access
  if (configuredId) {
    const publication = await api.getPublication(configuredId);

    if (!publication) {
      console.log(`      ${chalk.yellow('⚠')} Publication ${chalk.cyan(configuredId)} is not accessible with this API key: fix the id or the key, then rerun`);
      return { status: 'warned', reason: 'the configured publication is not accessible with this API key', output: { publication: { publicationId: configuredId, accessible: false } } };
    }

    console.log(`      ${chalk.green('✓')} ${chalk.cyan(publication.name)} ${chalk.dim(`(${publication.id})`)}`);
    if (publication.id !== configuredId) {
      writeBrandConfig(context, { 'marketing.newsletter.providers.beehiiv.publicationId': publication.id });
    }
    return { state: { publicationId: publication.id, publicationName: publication.name } };
  }

  // 2. Auto-match by brand name/id
  const nameLower = brandName.toLowerCase();
  const idLower = brandId.toLowerCase();
  const matchesBrand = (pub) => {
    const pubName = (pub.name || '').toLowerCase();
    return pubName.includes(nameLower)
      || pubName.includes(idLower)
      || nameLower.includes(pubName)
      || idLower.includes(pubName.replace(/\s+/g, '-'));
  };

  const publications = await api.listPublications();
  const match = publications.find(matchesBrand);

  if (match) {
    console.log(`      ${chalk.green('✓')} Auto-matched ${chalk.cyan(match.name)} ${chalk.dim(`(${match.id})`)}`);
    writeBrandConfig(context, { 'marketing.newsletter.providers.beehiiv.publicationId': match.id });
    return { state: { publicationId: match.id, publicationName: match.name } };
  }

  // 3. Nothing matches — publications are dashboard-only, print the values to copy
  console.log(`      ${chalk.yellow('⚠')} No publication matches ${chalk.cyan(brandName)}: create one at ${chalk.cyan(CREATE_URL)}:`);
  console.log(`        ${chalk.dim('Publication name:')}       ${chalk.cyan(brandName)}`);
  console.log(`        ${chalk.dim('This publication is...:')} ${chalk.cyan(brandConfig.brand?.description || `News and updates from ${brandName}`)}`);
  console.log(`        ${chalk.dim('Subdomain:')}              ${chalk.cyan(brandId)}`);

  // Interactive runs: open the dashboard and poll until the publication
  // appears (same auto-match), then land it in omega.json5
  if (canPrompt(context.options)) {
    const result = await openBrowserAndPoll({
      url: CREATE_URL,
      label: 'the Beehiiv workspace settings',
      promptMessage: `Create the publication for ${chalk.cyan(brandName)} with the values above.`,
      waitMessage: 'Waiting for the publication to appear',
      check: async () => {
        const fresh = (await api.listPublications()).find(matchesBrand);
        return fresh ? { done: true, result: fresh } : { done: false };
      },
      intervalMs: 10000,
      indent: '        ',
      env: context.options?.env,
    });

    if (result.success && result.result) {
      const created = result.result;
      console.log(`      ${chalk.green('✓')} ${chalk.cyan(created.name)} ${chalk.dim(`(${created.id})`)}`);
      writeBrandConfig(context, { 'marketing.newsletter.providers.beehiiv.publicationId': created.id });
      return { state: { publicationId: created.id, publicationName: created.name } };
    }
  }

  console.log(`      ${chalk.dim('→')} Once it is there, ${finishWith('newsletter')}`);
  return { status: 'warned', reason: `no publication yet: create one in the beehiiv dashboard, then ${finishWith('newsletter')}`, output: { publication: { missing: true, suggestedName: brandName } } };
};
