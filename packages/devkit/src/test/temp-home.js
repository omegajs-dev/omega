/**
 * The machine home, pointed at a temp dir for the length of ONE test process.
 * The kit's runner gives each suite file its own process, so no two share one.
 *
 * Every `loadConfig()` records its brand's line in the machine registry
 * (`$OMEGA_HOME/brands.json`, default `~/.omega`); a fixture must never land in
 * the developer's real one. One require at the top of a file that loads a brand
 * fixture (or spawns a verb that does) is the whole contract, and every child
 * it spawns inherits the redirect.
 */
const path = require('node:path');
const { takeScratchHome } = require('./scratch-home');

const giveBack = takeScratchHome();
const OMEGA_HOME = process.env.OMEGA_HOME;

// Claude Code's config folder is machine state too: a verb that checks the
// omega plugin must never read or change the developer's real one.
process.env.CLAUDE_CONFIG_DIR = path.join(OMEGA_HOME, 'claude');

process.on('exit', giveBack);

module.exports = { OMEGA_HOME };
