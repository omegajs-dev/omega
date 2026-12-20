// Libraries
const path = require('path');
const { createCliRouter } = require('@omega.js/devkit/cli-router');
const { verbOf, verbEnvironment } = require('@omega.js/devkit/verbs');
const { setEnvironment } = require('@omega.js/config/environment');

// The verb's environment, named before any command loads, so its .env overlay and the
// config overlay build.js composes are one word.
const environment = verbEnvironment(verbOf(process.argv.slice(2)));
if (environment) setEnvironment(environment);

// Resolve the .env cascade from the project root
// (shell > target .env > brand .env > company .env), with that environment's overlay.
// The target name keeps the shared levels to the extension's keys, as its CI build gets
// them, and delivers GOOGLE_ANALYTICS_SECRET_EXTENSION as GOOGLE_ANALYTICS_SECRET.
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
