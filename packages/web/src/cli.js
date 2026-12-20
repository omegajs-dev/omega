/**
 * The @omega.js/web CLI dispatcher: devkit's shared router over
 * src/commands/. `omega` with no command prints help: there is no setup verb,
 * and every verb runs the local scaffold itself.
 */
const path = require('node:path');
const { verbOf, verbEnvironment } = require('@omega.js/devkit/verbs');

// Resolve the .env cascade from the consumer project before any command runs
// (shell > target .env > brand .env > company .env), with the verb's own overlay.
// The target name keeps the shared levels to web's keys, as its CI build gets them,
// and delivers GOOGLE_ANALYTICS_SECRET_WEB as GOOGLE_ANALYTICS_SECRET.
require('@omega.js/config').loadEnv(process.cwd(), { target: 'web', environment: verbEnvironment(verbOf(process.argv.slice(2))) });

const { createCliRouter } = require('@omega.js/devkit/cli-router');

// Command name → positional/flag aliases
const ALIASES = {
  dev: ['serve', 'start', '--dev'],
  build: ['-b', '--build'],
  deploy: ['-d', '--deploy'],
  update: ['-u', '--update'],
  customize: ['-cz', '--customize'],
  translate: ['--translate', 'translation'],
  audit: ['-a', '--audit'],
  purge: ['-cf', '--purge', 'cloudflare-purge'],
  // -t = test on EVERY framework (mirrored-implementation rule) — translate
  // deliberately has no single-letter alias so the muscle-memory flag is safe
  test: ['-t', '--test'],
  clean: ['-c', '--clean'],
  version: ['-v', '--version'],
};

const Main = createCliRouter({
  commandsDir: path.join(__dirname, 'commands'),
  aliases: ALIASES,
  defaultCommand: 'help',
});

module.exports = Main;
