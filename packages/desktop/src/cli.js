// Libraries
const path = require('path');
const { createCliRouter } = require('@omega.js/devkit/cli-router');
const { isBoxVerbArgv } = require('@omega.js/devkit/omega-bin');

// The .env cascade and the signing paths, for every verb but the signing box's.
// `runner` and `sign-windows` belong to a MACHINE, not a project: they read the
// shell and `<runner home>\.env` and nothing else, so a brand's GH_TOKEN can
// never register the box's runners.
if (!isBoxVerbArgv(process.argv.slice(2))) {
  require('./utils/load-env.js').loadDesktopEnv(process.cwd(), {
    logger: new (require('@omega.js/devkit/logger'))('env'),
  });
}

// Dispatch is the shared devkit router; this file owns only the alias table and
// the commands directory. ELECTRON_RUN_AS_NODE stripping stays in cli-run.js,
// the bin body: it must happen before anything Electron-adjacent loads.
module.exports = createCliRouter({
  commandsDir: path.join(__dirname, 'commands'),
  defaultCommand: 'help',
  aliases: {
    clean:            ['-c', '--clean'],
    dev:              ['serve', 'start', '--dev'],
    version:          ['-v', '--version'],
    build:            ['-b', '--build'],
    deploy:           ['-d', '--deploy'],
    publish:          ['-p', '--publish'],
    release:          ['-r', '--release'],
    test:             ['-t', '--test'],
    update:           ['-u', '--update'],
    logs:             ['--logs', 'log'],
    'validate-certs': ['certs', '--validate-certs'],
    'sign-windows':   ['--sign-windows'],
    'finalize-release': ['finalize', '--finalize-release'],
    runner:           ['--runner'],
    launch:           ['open', '--launch'],
  },
});
