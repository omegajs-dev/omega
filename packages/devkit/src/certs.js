/**
 * The signing certificates' public door: WHEN one expires (certificateExpiry).
 *
 * WHERE each signing file is kept is its env schema row's to say, and `heldFile`
 * (@omega.js/config) finds it. Nothing COPIES signing material into a target: a copy is a
 * duplicate a build could silently sign with. Each file is read IN PLACE, and the paths are
 * derived once, at the desktop env load, by `signing-env.js`.
 */
const { certificateExpiry, EXPIRY_WARN_DAYS } = require('./certificate-expiry.js');

module.exports = { certificateExpiry, EXPIRY_WARN_DAYS };
