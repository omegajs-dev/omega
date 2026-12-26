const path = require('path');
const BaseCommand = require('./base-command');
const { cleanDirs } = require('@omega.js/devkit/clean-dirs');
const { STAGED_DIR } = require('../utils/stage-functions');

/**
 * `omega clean`: empty dist/, the target's build output, and touch nothing else.
 * `.temp/` stays: a running emulator's record of itself is in there, no build output.
 */
class CleanCommand extends BaseCommand {
  async execute() {
    this.log(`Cleaning ${STAGED_DIR}...`);
    cleanDirs([path.join(this.firebaseProjectPath, STAGED_DIR)]);
  }
}

module.exports = CleanCommand;
