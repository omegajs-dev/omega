/**
 * Push the brand's directory entry to the parent project's Firestore at
 * brands/{brand.id}: identity plus the blocks the brand declares. An unchanged
 * config performs zero writes.
 *
 * MERGE-write, unlike the server service's replace, on purpose: whatever the hub
 * keeps on the same document survives every push. A section the brand drops from
 * config is still removed, because the mask names every section the framework
 * owns, with a value or not.
 */
const { isDeepStrictEqual } = require('node:util');
const chalk = require('chalk').default;

const { OWNED_SECTIONS, buildEntry, ownedSlice } = require('../lib/blocks.js');

module.exports = async function ensureEntry(context) {
  const { brandConfig, db, options } = context;
  const dryRun = options?.dryRun || false;

  const docPath = `brands/${brandConfig.brand.id}`;
  const desired = buildEntry(brandConfig);
  const blocks = Object.keys(desired).filter((key) => key !== 'brand' && key !== 'github');

  const current = await db.getDoc(docPath);

  if (isDeepStrictEqual(ownedSlice(current), desired)) {
    console.log(`      ${chalk.green('✓')} Directory entry ${chalk.dim(docPath)} in sync${blocks.length > 0 ? chalk.dim(` (${blocks.join(', ')})`) : ''}`);
    return { output: { entry: { synced: true, blocks } } };
  }

  const action = current ? 'update' : 'create';

  if (dryRun) {
    console.log(`      ${chalk.yellow('[DRY RUN]')} Would ${action} directory entry ${chalk.cyan(docPath)}`);
    return { output: { entry: { planned: action, blocks } } };
  }

  await db.patchDoc(docPath, desired, OWNED_SECTIONS);

  console.log(`      ${chalk.green('✓')} Directory entry ${chalk.dim(docPath)} ${action}d${blocks.length > 0 ? chalk.dim(` (${blocks.join(', ')})`) : ''}`);

  return { output: { entry: { [`${action}d`]: true, blocks } } };
};
