// Libraries
const { releasesOn } = require('@omega.js/config');
const build = require('../build.js');
const logger = build.logger('publish');
const { runPipeline } = require('../utils/build-pipeline.js');

/**
 * Publish from an already-built tree (`--local` cleans first): the ship keys the
 * shipped formats need are checked first, so a runner never dies on a missing
 * login, then cert validation runs STRICT, since publish puts a build in front of
 * users (validate-certs.js owns which leg is strict).
 * @param {object} [options] - The verb's options: `local`.
 * @param {object} [config] - The resolved desktop config. With releases off the last
 *   step is the package pipeline: the same signed build, no upload, no `hooks/release/*`.
 * @returns {{ env: object, steps: object[] }} The plan runPipeline executes.
 */
function plan(options, config) {
  options = options || {};

  const steps = [];

  if (options.local === true) {
    steps.push({ type: 'clean' });
  }

  steps.push({ type: 'ship-keys' }, { type: 'validate-certs', strict: true }, { type: 'gulp', task: releasesOn(config) ? 'publish' : 'packageBuild' });

  return {
    env: { OMEGA_BUILD_MODE: 'true', OMEGA_IS_PUBLISH: 'true' },
    steps: steps,
  };
}

module.exports = async function (options) {
  logger.log('Running publish...');

  const config = build.getConfig({ env: options?.env });
  if (!releasesOn(config)) {
    logger.log(`Releases are off (config.${releasesOn.path} is false, or its section is): building the installers, publishing nothing.`);
  }

  await runPipeline(plan(options, config), options);
};

module.exports.plan = plan;
