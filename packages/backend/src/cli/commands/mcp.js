const path = require('path');
const BaseCommand = require('./base-command');
const { STAGED_DIR } = require('../utils/stage-functions');

class McpCommand extends BaseCommand {
  async execute() {
    const self = this;

    // The MCP server reads its config from the staged tree, which a fresh clone
    // lacks. The stage and the read below must name the same environment, or this
    // process reads an overlay its own stage never composed.
    await this.ensureStaged({ environment: 'development' });
    const functionsDir = path.join(self.firebaseProjectPath, STAGED_DIR);

    // Load the .env cascade so OMEGA_ADMIN_KEY is available
    require('@omega.js/config').loadEnv(functionsDir, { environment: 'development', env: this.env });

    // Resolve auth credentials
    const adminKey = self.argv.key
      || this.env.OMEGA_ADMIN_KEY
      || '';
    const userToken = self.argv.token || '';

    const { startServer } = require('../../mcp/index.js');

    // startServer owns the URL chain past the flag: the env var, then the
    // classic hosting port
    await startServer({
      baseUrl: self.argv.url,
      adminKey: userToken ? '' : adminKey,
      userToken,
      cwd: functionsDir,
      env: this.env,
    });
  }
}

module.exports = McpCommand;
