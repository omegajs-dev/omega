/**
 * The desktop layers, as devkit's `createInApp` takes them: per layer, the helper
 * names its app hands `fn` (the one home of that list, read by the in-app suite
 * converter too), the option keys an inApp call may pass, and its drive.
 * `boot` with `view` hands its `viewHelpers` in place of its `helpers`.
 */

const { harnessDrive } = require('./runners/electron.js');
const { bootDrive } = require('./runners/boot.js');

module.exports = {
  main: { helpers: ['omega'], options: [], drive: harnessDrive('main') },
  renderer: { helpers: ['page'], options: [], drive: harnessDrive('renderer') },
  boot: {
    helpers: ['omega', 'projectRoot', 'appRoot', 'frameworkDistRoot', 'distSnapshotBefore', 'require'],
    viewHelpers: ['page'],
    options: ['view'],
    drive: bootDrive,
  },
};
