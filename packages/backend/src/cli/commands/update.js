/**
 * `mgr update`: dependency freshness (npu-outdated semantics):
 * installed/wanted/latest + patch/minor/major per dep, a release the person's
 * own npm would refuse as too new QUARANTINED. A bare run installs the
 * non-quarantined, non-breaking set (`--major` opts into breaking) through
 * npu when present; `--dry-run` reports and installs nothing. The whole verb
 * is the shared devkit implementation; it runs against the TARGET ROOT's
 * package.json.
 */
const BaseCommand = require('./base-command');
const { runUpdate, updateFlags } = require('@omega.js/devkit/update');

class UpdateCommand extends BaseCommand {
  async execute() {
    const argv = this.argv || {};

    await runUpdate({
      dir: this.firebaseProjectPath,
      ...updateFlags(argv),
      logger: console,
      env: this.env,
    });
  }
}

module.exports = UpdateCommand;
