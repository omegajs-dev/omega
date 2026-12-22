/**
 * The `node` section: the two Node majors a brand needs, the one home of both
 * numbers. Every other place that names one reads it through node-versions.js.
 */

// Resolution only (`materialize: false`): a copy in a brand file would hold that
// brand on the old major when the framework moves.
const nodeMajor = (key, major, description) => ({ path: `node.${key}`, type: 'integer', required: false, default: major, materialize: false, description });

const SHARED = [
  nodeMajor('toolchain', 24, 'The Node major every machine runs this brand on: installs, omega commands, tests and CI, for every target. The manage walk writes it into the root `.nvmrc` and the root `package.json` (`devEngines.runtime`), and npm refuses any other major.'),
];

const BACKEND = [
  nodeMajor('runtime', 22, "The Node major Google runs the uploaded functions on, written as `engines.node` of the backend's `dist/package.json` and nowhere else. 1st gen functions run on nothing newer than 22."),
];

module.exports = { NODE_RULES: { shared: SHARED, backend: BACKEND } };
