/**
 * The per-listing store values: a listing's id, and for Chrome the publisher ID
 * of the account that owns it. A store gives these to a HUMAN, so the walk asks
 * and lands them in config/omega.json5: both are public, so never a `.env` key.
 *
 * "Not yet" is a real answer: Skip leaves the config untouched and the next run
 * asks again. Firefox never asks, since its id IS the manifest gecko id and the
 * format table gives that store no listing to collect.
 */
const chalk = require('chalk').default;
const { getAtPath } = require('@omega.js/config');
const { listingValue, listingPaths, listingManualStep } = require('@omega.js/devkit/ship-plan');

const { resolveConfigValue } = require('../../../lib/config-flow.js');

/**
 * Ask for what one store lacks: one gate and one dashboard opened, then a paste
 * per value. A declined gate, or a run that cannot ask, ends it there.
 * @param {object} context - The service context.
 * @param {object} format - The store's shipPlan entry.
 * @param {string} disablePath - Where the gate's Disable lands its `false`.
 * @param {string[]} paths - The config paths to fill.
 */
async function askForListing(context, format, disablePath, paths) {
  const values = paths.map(listingValue);

  for (const [index, path] of paths.entries()) {
    const first = index === 0;

    const answer = await resolveConfigValue(context, {
      path,
      label: `${format.label} ${values.map((value) => value.name).join(' and ')}`,
      disablePath,
      gate: first,
      instructions: [
        ...values.map((value) => `For the ${value.name}, ${value.how(format.console)}.`),
        // A store that lacks its id may have no listing at all
        ...(paths.some((missing) => missing.endsWith('.id'))
          ? ['A first upload can be the zip from the releases repo. Answer "Skip for now" if the listing does not exist yet.']
          : []),
      ],
      entry: {
        url: first ? format.console : null,
        message: `${format.label} ${values[index].name}:`,
      },
    });

    if (!answer) return;
  }
}

module.exports = async (context) => {
  const collected = [];
  const pending = [];

  for (const target of context.shipping) {
    for (const format of target.formats) {
      // Read again after the ask, which lands its answers in the brand config
      const read = () => listingPaths(context.brandConfig.targets[target.name], target.name, format.listing);

      // Disable means this brand does not ship to that store at all, so it
      // lands on the DECLARATION: one `false` stops the ask, the key ask
      // and the publish alike.
      const declaration = `targets.${target.name}.${format.path}`;
      await askForListing(context, format, declaration, read().missing);
      if (getAtPath(context.brandConfig, declaration) === false) continue;

      const { declared, missing } = read();
      collected.push(...declared);
      pending.push(...missing);

      if (missing.length > 0) {
        console.log(`      ${chalk.yellow('⚠')} ${listingManualStep({ label: format.label, console: format.console, paths: missing })}`);
      }
    }
  }

  if (pending.length > 0) {
    return {
      status: 'warned',
      reason: `no value yet at ${pending.join(', ')}`,
      output: { listings: { collected, pending } },
    };
  }

  if (collected.length > 0) {
    console.log(`      ${chalk.green('✓')} Store listings: ${chalk.cyan(collected.join(', '))}`);
  }

  return { output: { listings: { collected, pending } } };
};
