/**
 * @omega.js/devkit/test: the monorepo's test door. It passes on everything
 * `workkit-core/test` exports (Node's case functions and the kit's helpers; the
 * kit's door loads its own stdout guard) and adds `steps`, `happensWithin`, the two response
 * checks, `assertSuccess` and `assertError`, `withEnv`, `applyEnv`,
 * `silenceConsole`, `captureConsole`, `captureWrites`,
 * `freePort`, `describeRun`, `runOk`, `withOrigin`, `trackedFiles`,
 * `writeTree`, `writeLinkedTree`, `marked`, `fileBlock`, `failureOf`, `totals`, `verbEnv`, `startTestVerb`, `runTestVerb`,
 * `runKitFixture`, `stubModule`, `assertStubsLoaded`, `escapeRegex`, `parentPid` and `VERB_DEADLINE`. A suite takes `assert` from Node.
 */

const kit = require('workkit-core/test');
const { assertSuccess, assertError } = require('./http-matchers.js');
const { steps } = require('./steps.js');
const { happensWithin } = require('./happens-within.js');
const { withEnv, applyEnv } = require('./with-env.js');
const { silenceConsole } = require('./silence-console.js');
const { captureConsole } = require('./capture-console.js');
const { captureWrites } = require('./capture-writes.js');
const { freePort } = require('./free-port.js');
const { describeRun } = require('./describe-run.js');
const { runOk } = require('./run-ok.js');
const { withOrigin } = require('./with-origin.js');
const { trackedFiles } = require('./tracked-files.js');
const { writeTree, writeLinkedTree } = require('./write-tree.js');
const { marked, fileBlock, failureOf, totals } = require('./kit-output.js');
const { verbEnv, startTestVerb, runTestVerb, runKitFixture } = require('./verb-child.js');
const { parentPid } = require('./parent-pid.js');
const { stubModule } = require('./stub-module.js');
const { assertStubsLoaded } = require('./stubs-loaded.js');
const { escapeRegex } = require('../escape-regex.js');

// The cap on a verb a suite runs to its end in a child: a build, or a target's checks and stage, then a runner pass.
const VERB_DEADLINE = kit.SPAWN_DEADLINE * 4;

module.exports = {
  ...kit, steps, happensWithin, assertSuccess, assertError, withEnv, applyEnv, silenceConsole, captureConsole, captureWrites, freePort, describeRun, runOk, withOrigin, trackedFiles, writeTree, writeLinkedTree, marked, fileBlock, failureOf, totals, verbEnv, startTestVerb, runTestVerb, runKitFixture, stubModule, assertStubsLoaded, escapeRegex, parentPid, VERB_DEADLINE,
};
