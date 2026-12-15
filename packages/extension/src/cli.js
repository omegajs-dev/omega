// Libraries
const path = require('path');
const { createCliRouter } = require('@omega.js/devkit/cli-router');

// Resolve the .env cascade from the project root
// (shell > local .env > brand .env > company .env). The target name delivers
// the schema's `deliverAs` renames into process.env (#678) — the brand's
// GOOGLE_ANALYTICS_SECRET_EXTENSION arrives as GOOGLE_ANALYTICS_SECRET.
require('@omega.js/config').loadEnv(process.cwd(), { target: 'extension' });

// Dispatch is the shared devkit router's; this file owns only the alias table
// and the commands directory. A bare `omega` prints help: there is no setup
// verb, since every verb runs the local scaffold itself.
module.exports = createCliRouter({
  commandsDir: path.join(__dirname, 'commands'),
  defaultCommand: 'help',
  aliases: {
    build: ['-b', '--build'],
    clean: ['-c', '--clean'],
    deploy: ['-d', '--deploy'],
    dev: ['serve', 'start', '--dev'],
    test: ['-t', '--test'],
    update: ['-u', '--update'],
    version: ['-v', '--version'],
  },
});
