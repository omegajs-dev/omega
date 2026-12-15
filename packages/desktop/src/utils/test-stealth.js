// test-stealth: the ONE answer to "should test-run UI stay invisible and never take the
// focus?". True in Testing mode unless the developer is watching (OMEGA_TEST_SHOW=1).
//
// Pass the omega instance when you have one. Without one (the harness, pre-initialize code)
// the env's own OMEGA_ENVIRONMENT answers.

const { isTesting } = require('./mode-helpers.js');

function isTestStealth(omega, { env = process.env } = {}) {
  const testing = omega ? omega.isTesting({ env }) : isTesting({ env });
  return testing && env.OMEGA_TEST_SHOW !== '1';
}

module.exports = isTestStealth;
