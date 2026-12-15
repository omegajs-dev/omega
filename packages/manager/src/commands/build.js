/**
 * `omega build` at a brand root: compile every target through its own `build`
 * script, backend first.
 *
 *   omega build                     → every target
 *   omega build --target=web,api    → an explicit set (target key or dir name)
 *
 * The walk is lib/verb-fanout.js. Targets are independent: a failing one never
 * stops the rest, and any failure exits 1.
 */
const { runVerbFanout } = require('../lib/verb-fanout.js');

module.exports = async (options = {}, deps = {}) => runVerbFanout('build', options, deps);
