/**
 * `mgr update` — dependency freshness (npu-outdated semantics):
 * installed/wanted/latest + patch/minor/major per dep, releases younger than
 * --min-age days (default 7) QUARANTINED. A bare run installs the
 * non-quarantined, non-breaking set (`--major` opts into breaking) through
 * npu when present; `--dry-run` reports and installs nothing. The whole verb
 * is the shared devkit implementation; it runs against the TARGET ROOT's
 * package.json.
 */
const BaseCommand = require('./base-command');
const { runUpdate } = require('@omega.js/devkit/update');

class UpdateCommand extends BaseCommand {
  async execute() {
    const argv = this.argv || {};

    await runUpdate({
      dir: this.firebaseProjectPath,
      dryRun: argv.dryRun,
      major: argv.major,
      minAge: argv.minAge,
      forceFresh: argv.forceFresh,
      logger: console,
      env: this.env,
    });
  }
}

module.exports = UpdateCommand;
