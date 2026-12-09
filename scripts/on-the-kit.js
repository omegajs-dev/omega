/**
 * The packages on workkit-core's runner: their suites register through a door
 * and export nothing, and their `test` script starts the kit's runner. A
 * framework on the list carries every brand target of its type, since that
 * target's `omega test` starts the same runner. The two guards that read it:
 * scripts/stdout-guard-wiring.test.js and packages/devkit/test/runner/case-files.test.js.
 */

const ON_THE_KIT = ['account', 'analytics', 'backend', 'client', 'config', 'devkit', 'manager', 'mcp-router', 'monitoring', 'template-kit', 'web'];

module.exports = { ON_THE_KIT };
