/**
 * `omega clean` at a brand root: wipe every target's build output through its
 * own `clean` script.
 *
 *   omega clean                     → every target
 *   omega clean --target=web,api    → an explicit set (target key or dir name)
 *
 * The walk is lib/verb-fanout.js. Targets are independent: a failing one never
 * stops the rest, and any failure exits 1.
 */
const { runVerbFanout } = require('../lib/verb-fanout.js');

module.exports = async (options = {}, deps = {}) => runVerbFanout('clean', options, deps);
