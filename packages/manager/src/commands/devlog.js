/**
 * `omega-manager devlog` — generate a commit-digest blog post from recent
 * GitHub activity and publish it to the brand's website target.
 *
 * Flags: --brand=<id> (a guard: it must name the brand this runs in),
 * --days=<n> overrides devlog.providers.ghostii.lookbackDays,
 * --dry-run collects + generates only and writes a preview to .omega/devlog/
 * instead of publishing.
 */
const chalk = require('chalk').default;

const { runDevlog } = require('../devlog/index.js');

module.exports = async (options) => {
  try {
    await runDevlog(process.cwd(), {
      brand: options.brand,
      days: options.days,
      dryRun: options.dryRun,
      env: options.env,
    });
  } catch (error) {
    console.error(`${chalk.red('❌ Error')}${chalk.dim(`: ${error.message}`)}`);
    return 1;
  }
};
