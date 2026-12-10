// Public test API: what a brand's backend suites require. It passes on everything
// devkit's door exports (describe, test and the helpers) and adds `emulator()`,
// the run's emulator helpers, and `LANE_ENV`, the var an opened lane names itself in;
// a suite checks with node:assert/strict:
// const { describe, test, emulator } = require('@omega.js/backend/test');
// Require it at the top of the file: emulator() ends its helpers with the file from there.

module.exports = {
  ...require('@omega.js/devkit/test'),
  emulator: require('./emulator.js').emulator,
  LANE_ENV: require('../utils/test-lanes.js').LANE_ENV,
};
