// Resolve the build OUTPUT directory for a project root.
//
// Default `<root>/dist`. `OMEGA_BUILD_OUTPUT` (absolute, or relative to the root) redirects
// the whole output, so a boot-test build never writes over a running `npm start`'s dist/.
//
// Build-time only: the runtime still reads `<appRoot>/dist`, because the boot runner stages
// an app root whose dist IS the redirected output.

const path = require('path');

module.exports = function distRoot(root, { env = process.env } = {}) {
  const override = env.OMEGA_BUILD_OUTPUT;

  if (!override) {
    return path.join(root, 'dist');
  }

  return path.isAbsolute(override) ? override : path.resolve(root, override);
};
