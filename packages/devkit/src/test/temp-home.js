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
const { makeTempDir } = require('../temp-dir.js');

const home = makeTempDir('omega-test-home-');
const OMEGA_HOME = home.path();
// Claude Code's config folder is machine state too: a verb that checks the
// omega plugin must never read or change the developer's real one.
const CLAUDE_CONFIG_DIR = home.path('claude');
Object.assign(process.env, { OMEGA_HOME, CLAUDE_CONFIG_DIR });

process.on('exit', () => home.remove());

module.exports = { OMEGA_HOME, CLAUDE_CONFIG_DIR };
