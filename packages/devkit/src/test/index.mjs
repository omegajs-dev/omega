/**
 * @omega.js/devkit/test: the monorepo's test door. It passes on everything
 * `workkit-core/test` exports (Node's case functions and the kit's helpers; the
 * kit's door loads its own stdout guard) and adds devkit's helpers below, each
 * described in its own file. A suite takes `assert` from Node.
 *
 * Every door is an ES module, as the kit's is: `import` takes each word by name,
 * `require()` loads the same one instance, and `export *` carries the kit's
 * words with no list of them. A helper file here exports `{ name, ... }` alone,
 * the form an ES module reads the names of.
 */

// First: every suite file runs on a throwaway omega home and Claude config folder
// of its own. So no module a verb loads may load this door.
import './temp-home.js';
import { SPAWN_TIMEOUT } from 'workkit-core/test';

export * from 'workkit-core/test';
export { assertSuccess, assertError } from './http-matchers.js';
export { steps } from './steps.js';
export { happensWithin } from './happens-within.js';
export { ownEnv, withEnv, applyEnv, changedEnvNames } from './with-env.js';
export { silenceConsole } from './silence-console.js';
export { captureConsole } from './capture-console.js';
export { captureWrites } from './capture-writes.js';
export { silentWatch } from './silent-watch.js';
export { freePort, freePorts } from './free-port.js';
export { describeRun } from './describe-run.js';
export { runOk } from './run-ok.js';
export { withOrigin } from './with-origin.js';
export { trackedFiles } from './tracked-files.js';
export { writeTree, writeLinkedTree } from './write-tree.js';
export { marked, fileBlock, marksOf, failureOf, totals } from './kit-output.js';
export { verbEnv, startTestVerb, runTestVerb, timedOutOutput, askUntilEnded, runKitFixture } from './verb-child.js';
export { machineEnv, seededMachine } from './machine-env.js';
export { parentPid } from './parent-pid.js';
export { stubModule } from './stub-module.js';
export { assertStubsLoaded } from './stubs-loaded.js';
export { bundledModule } from './bundled-module.js';
export { PASTED_SECRETS, shownPieces } from './pasted-secrets.js';
export { escapeRegex } from '../escape-regex.js';

// The cap on a verb a suite runs to its end in a child: a build, or a target's checks and stage, then a runner pass.
export const VERB_TIMEOUT = SPAWN_TIMEOUT * 4;

// The limit of a hook or case that awaits one such verb: past the verb's own, so a verb cut off
// there still ends and its output is in the failure.
export const VERB_CASE_TIMEOUT = VERB_TIMEOUT + SPAWN_TIMEOUT;
