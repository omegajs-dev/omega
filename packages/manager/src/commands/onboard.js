/**
 * `omega onboard [id]`: create (or converge) a brand monorepo.
 *
 * Flags pre-answer the wizard: --id/--name/--url/--description/--tagline,
 * --targets=web,backend (or `none`), --owner=<GitHub owner>,
 * --company=<company brand id>, --admins=a@example.com,b@example.com. Prompts
 * fill the gaps in a TTY; without one the rest derives. --dry-run prints the
 * file plan without writing or prompting; --manage/--no-manage forces the manage
 * handoff, and --no-dev stops a first run before its install and dev stack.
 */
const { runOnboard } = require('../onboard.js');

module.exports = async (options) => {
  const report = await runOnboard(process.cwd(), {
    id: options.id ?? options._?.[1],
    name: options.name,
    url: options.url,
    description: options.description,
    tagline: options.tagline,
    targets: options.targets,
    owner: options.owner,
    company: options.company,
    admins: options.admins,
    dryRun: options.dryRun,
    manage: options.manage,
    dev: options.dev,
    env: options.env,
  });

  const failed = (code) => code != null && code !== 0;
  if (!report.valid || report.installed === false || failed(report.manageExitCode) || failed(report.devExitCode)) {
    return 1;
  }
};
