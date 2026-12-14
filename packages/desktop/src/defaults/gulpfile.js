// Consumer gulpfile: the framework's gulp pipeline, resolved through the
// require climb so it works wherever npm hoists the framework (brand-root
// node_modules in a monorepo, local node_modules standalone). A hardcoded
// ./node_modules/@omega.js/desktop/... path breaks under workspace hoisting.
module.exports = require('@omega.js/desktop/gulp');
