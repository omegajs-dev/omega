// Public test API: what a brand's backend suites load. It passes on everything
// devkit's door exports (describe, test and the helpers) and adds `emulator()`,
// the run's emulator helpers, and `LANE_ENV`, the var an opened lane names itself in;
// a suite checks with node:assert/strict:
// const { describe, test, emulator } = require('@omega.js/backend/test');
// Load it at the top of the file: emulator() ends its helpers with the file from there.

export * from '@omega.js/devkit/test';
export { emulator } from './emulator.js';
export { LANE_ENV } from '@omega.js/devkit/test/declared-lanes';
