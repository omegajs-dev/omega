/**
 * The desktop layers, as devkit's `createInApp` takes them: per layer, the helper
 * names its app hands `fn` (the one home of that list, read by the in-app suite
 * converter too), the option keys an inApp call may pass, how long its launch
 * may stay silent, and its drive.
 * `boot` with `view` hands its `viewHelpers` in place of its `helpers`.
 */

const { harnessDrive } = require('./runners/electron.js');
const { bootDrive } = require('./runners/boot.js');
const { idleBudget } = require('./runners/app-child.js');

const launch = idleBudget();

module.exports = {
  main: { helpers: ['omega', 'scratchDir'], options: [], launch, drive: harnessDrive('main') },
  renderer: { helpers: ['page'], options: [], launch, drive: harnessDrive('renderer') },
  boot: {
    helpers: ['omega', 'projectRoot', 'appRoot', 'frameworkDistRoot', 'distSnapshotBefore', 'require'],
    viewHelpers: ['page'],
    options: ['view'],
    launch,
    drive: bootDrive,
  },
};
