/**
 * The signing-tree READERS, in one place: WHERE the tree is (signingTree) and
 * WHEN what it holds expires (certificateExpiry).
 *
 * Nothing COPIES signing material into a target: a copy is a duplicate a build
 * could silently sign with. Each file is read IN PLACE, the brand's over its company's, and
 * the paths into it are derived once, at the desktop env load, by `signing-env.js`.
 */
const { signingTree, certsSourceDir } = require('./signing-tree.js');
const { certificateExpiry, EXPIRY_WARN_DAYS } = require('./certificate-expiry.js');

module.exports = { signingTree, certsSourceDir, certificateExpiry, EXPIRY_WARN_DAYS };
