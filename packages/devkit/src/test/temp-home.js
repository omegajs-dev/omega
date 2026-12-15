/**
 * The machine home of one suite process, taken by the test door before anything
 * else it loads. The runner gives each suite file its own process, so each file
 * has a home of its own, gone when its process ends, and every program it starts
 * inherits it: no `loadConfig()` reaches the real brand list
 * (`$OMEGA_HOME/brands.json`, default `~/.omega`), and no Claude Code call the
 * real `CLAUDE_CONFIG_DIR`.
 * Under an `omega test` verb, which names its run facts on `OMEGA_TEST_RUN`, the
 * home starts with a copy of the verb's brand list, so a brand's suite still finds
 * its company; under a plain runner it starts empty.
 */
const jetpack = require('fs-jetpack');
const { makeTempDir } = require('../temp-dir.js');
const { RUN_FACTS_ENV } = require('./run-facts.js');

const home = makeTempDir('omega-test-home-');
const OMEGA_HOME = home.path();
// Claude Code's config folder is machine state too: a verb that checks the
// omega plugin must never read or change the developer's real one.
const CLAUDE_CONFIG_DIR = home.path('claude');

if (process.env[RUN_FACTS_ENV]) {
  // Required here: only a verb's suite reads the list, and the config package is a load every other suite skips
  const { registryFile } = require('@omega.js/config');
  const list = registryFile();
  if (jetpack.exists(list)) jetpack.copy(list, registryFile({ env: { OMEGA_HOME } }));
}
Object.assign(process.env, { OMEGA_HOME, CLAUDE_CONFIG_DIR });

process.on('exit', () => home.remove());

module.exports = { OMEGA_HOME, CLAUDE_CONFIG_DIR };
