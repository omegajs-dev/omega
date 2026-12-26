/**
 * `omega update`: devkit's runUpdate on this target, each install started as safe-install.js
 * starts any, and under `--dry-run` only named.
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
