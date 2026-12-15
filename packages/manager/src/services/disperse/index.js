/**
 * Disperse service: registered on purpose with NO operations, as the home for the
 * next thing that cannot ride the config hierarchy. The walk prints it with
 * `no operations` until there is one (docs/manager/disperse.md).
 *
 * Never copy signing material here: the signing tree is READ IN PLACE, and a
 * build could silently sign with a stale copy.
 */
const { createServiceRunner } = require('../../lib/service-runner.js');

module.exports.run = createServiceRunner({ serviceDir: __dirname });
