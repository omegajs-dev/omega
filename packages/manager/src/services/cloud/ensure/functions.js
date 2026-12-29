/**
 * Verify Cloud Functions prerequisites are ready: every API of the services
 * operation's one list, which that operation enables. Read-only.
 */
const chalk = require('chalk').default;
const { firstLine } = require('../../../lib/change.js');
const { finishWith } = require('../../../lib/run-gates.js');
const { REQUIRED_SERVICES } = require('./services.js');

module.exports = async function ensureFunctions(context) {
  const { firebaseApi: api, projectId } = context;

  // A read that failed says nothing of any API, and the step builds nothing, so it only warns
  let enabled;
  try {
    enabled = new Set(await api.listEnabledServices(projectId));
  } catch (error) {
    const reason = `could not read which APIs are on: ${firstLine(error)}`;
    console.log(`      ${chalk.yellow('⚠')} Cloud Functions not checked: ${reason}`);
    return { status: 'warned', reason };
  }

  const off = REQUIRED_SERVICES.filter((service) => !enabled.has(service));
  const ready = off.length === 0;

  if (ready) {
    console.log(`      ${chalk.green('✓')} Cloud Functions ready`);
  } else {
    console.log(`      ${chalk.yellow('⚠')} Not enabled for Cloud Functions: ${off.join(', ')}`);
    console.log(`      ${chalk.dim('→')} The services operation enables them: ${finishWith('cloud')}`);
  }

  return {
    ...(ready ? {} : { status: 'warned', reason: `the functions need APIs that are off: ${off.join(', ')}` }),
    state: {
      functions: {
        ready,
        services: Object.fromEntries(REQUIRED_SERVICES.map((service) => [service.replace('.googleapis.com', ''), enabled.has(service)])),
      },
    },
  };
};
