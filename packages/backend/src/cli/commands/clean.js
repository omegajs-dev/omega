const BaseCommand = require('./base-command');
const { runProgram } = require('@omega.js/devkit/start-program');

class CleanCommand extends BaseCommand {
  async execute() {
    const NPM_CLEAN_SCRIPT = 'rm -fr node_modules && rm -fr package-lock.json && npm cache clean --force && npm install && npm rb';
    
    // Execute
    await runProgram(NPM_CLEAN_SCRIPT, { env: this.env });
  }
}

module.exports = CleanCommand;
