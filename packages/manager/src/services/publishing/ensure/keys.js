/**
 * The developer keys this brand's declared formats cannot ship without.
 *
 * The setup gate already collected what an interactive run could, so by here
 * the environment IS the answer. What is still missing is a warning: the brand
 * can be set up and go live without it, and the publish itself refuses. It
 * carries the same line shape push-secrets prints, naming the key, the
 * declaration that requires it, and the walk that collects it.
 *
 * Names only: a value never reaches the log.
 */
const chalk = require('chalk').default;
const { missingEnvKeys } = require('@omega.js/config');
const { shipKeyRefusal } = require('@omega.js/devkit/ship-plan');

module.exports = (context) => {
  const plan = context.shipping.flatMap((target) => target.formats);
  const { env = process.env } = context.options || {};
  const missing = missingEnvKeys(context.brandConfig, env, { verb: 'publish' });

  if (missing.length > 0) {
    const reason = shipKeyRefusal(missing);
    console.log(`      ${chalk.yellow('⚠')} ${reason.replaceAll('\n', '\n      ')}`);

    return { status: 'warned', reason, output: { keys: { missing: missing.map((entry) => entry.key) } } };
  }

  const configured = [...new Set(plan.flatMap((entry) => entry.requires))];

  if (configured.length === 0) {
    // The sanctioned answer for a brand that ships only release assets: the
    // dmg, the deb, the AppImage and the zips need no credential at all.
    console.log(`      ${chalk.green('✓')} No ship credentials needed ${chalk.dim('(every declared format ships to the releases repo)')}`);
    return { output: { keys: { configured } } };
  }

  console.log(`      ${chalk.green('✓')} Ship credentials: ${chalk.cyan(configured.join(', '))}`);

  return { output: { keys: { configured } } };
};
