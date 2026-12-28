// Libraries
const build = require('../../build.js');
const logger = build.logger('serve');
const path = require('path');
const WebSocket = require('ws');
const { watchEnvChain } = require('@omega.js/devkit/env-watch');

// Load package
const package = build.getPackage('main');
const project = build.getPackage('project');
const config = build.getConfig();
const rootPathPackage = build.getRootPath('main');
const rootPathProject = build.getRootPath('project');

/**
 * Watch every layer of the `.env` chain. A change reloads the cascade into
 * `env`, so the next rebuild in THIS process reads a new, edited or
 * dropped key; a SHELL-set value still wins over every file. Armed in `serve`,
 * which the build series never includes, so a one-shot build opens no watch.
 * @param {string} root - the target root
 * @param {object} [options]
 * @param {string} [options.environment] - the environment whose overlay counts
 * @param {object} [options.env] - the environment reloaded (default: process.env)
 * @param {number} [options.since] - when that environment was loaded, in ms (default: the call)
 * @returns {{ inputs: Array<{ level: string, file: string }>, close: function }}
 */
function watchEnvSources(root, { environment, env, since } = {}) {
  return watchEnvChain({
    projectDir: root,
    target: 'extension',
    environment,
    env,
    since,
    log: (line) => logger.log(line),
  });
}

// Task
module.exports = function serve(complete) {
  // Log
  logger.log('Starting...');

  // The .env chain is a dev INPUT too, and this process read it after it began
  watchEnvSources(rootPathProject, { since: performance.timeOrigin });

  // A taken livereload port moves up by one, so two targets of one brand never
  // clash; a config `ports.livereload` pins it, and a busy pin is an error.
  // OMEGA_LIVERELOAD_PORT is set BEFORE any build task bakes it, so the built
  // extension always connects to THIS server.
  const { resolvePorts, envPort, CLASSIC_PORTS } = require('@omega.js/config');
  const pins = {};
  if (typeof config.ports?.livereload === 'number') {
    pins.livereload = config.ports.livereload;
  }

  return resolvePorts({ wanted: { livereload: envPort('livereload') || CLASSIC_PORTS.livereload }, pins })
    .then(({ ports, bumped }) => {
      process.env.OMEGA_LIVERELOAD_PORT = String(ports.livereload);
      if (bumped.length) {
        logger.log(`LiveReload port bumped to ${ports.livereload} (classic taken — another target's serve?)`);
      }

      try {
        // Get the local URL
        const server = new WebSocket.Server({ port: ports.livereload })

        // Log
        logger.log(`LiveReload server started on port ${ports.livereload}`);

        // Log connection
        server.on('connection', (socket, request) => {
          logger.log(`LiveReload client connected from local IP: ${request.socket.localAddress}`);
        });

        // Handle errors
        server.on('error', (error) => {
          logger.error('WebSocket error:', error);
        });

        // Set server
        global.websocket = server;
      } catch (error) {
        // Log error
        logger.error('Error starting LiveReload server:', error);
      }

      // Complete
      return complete();
    });
};

module.exports.watchEnvSources = watchEnvSources;
