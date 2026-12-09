/**
 * Test: the documented cron job actually RUNS
 * ([#495](https://github.com/Omega-JS-Stack/omega/issues/495)).
 *
 * `docs/backend/routes.md` § "New Cron Job (Consumer Project)" documented a
 * `Job.prototype.main` constructor shape, but the runner does
 * `await handler({ ctx, omega, context })` — a job written to the
 * doc was called as a plain function, its body never ran, and nothing errored.
 * That is the defect class that made legacy playlisteer's clear-promotions
 * route 500 for years (a pre-BEM export shape meeting a newer middleware).
 *
 * So the doc's example is not read here, it is EXECUTED: lifted out of the
 * markdown verbatim, dropped into a jobs directory, and run through the
 * runner's own `loadAndExecuteJobs`. A doc that drifts from the call shape goes
 * red the day it drifts.
 */
const path = require('path');
const jetpack = require('fs-jetpack');

const { loadAndExecuteJobs } = require('../../dist/omega/cron.js');
const assert = require('node:assert/strict');
const { describe, test, emulator, mkTmp, captureConsole } = require('@omega.js/backend/test');
const { frameworkDoc } = require('../helpers/_framework-doc.js');

const ROUTES_DOC = frameworkDoc('backend', 'routes.md');
const HEADING = '## New Cron Job (Consumer Project)';

// The line the documented job logs when its body runs.
const JOB_MARKER = 'Running daily job...';

/** The first fenced javascript block under the cron-job heading, verbatim. */
function documentedCronJob() {
  const doc = jetpack.read(ROUTES_DOC);
  const heading = doc.indexOf(HEADING);

  if (heading === -1) {
    throw new Error(`docs/backend/routes.md no longer carries "${HEADING}" — the consumer cron recipe must stay documented`);
  }

  const fence = doc.indexOf('```javascript', heading);
  const start = doc.indexOf('\n', fence) + 1;
  const end = doc.indexOf('```', start);

  return doc.slice(start, end);
}

describe('the documented consumer cron job runs under the real runner', () => {
  test('the-documented-job-body-executes', async (t) => {
    const { omega } = await emulator();
    const jobsDir = mkTmp('omega-cron-doc-');
    jetpack.write(path.join(jobsDir, 'documented-job.js'), documentedCronJob());

    const lines = captureConsole(t);
    await loadAndExecuteJobs('daily', jobsDir, omega, {});
    const output = lines.join('\n');

    assert.ok(output.includes(JOB_MARKER), 'the documented job must RUN when the runner calls it: a job the runner cannot call fails silently, exactly as this one did');
    assert.strictEqual(output.includes('Error executing:'), false, `the documented job must not throw: ${output}`);
    assert.ok(output.includes('Completed!'), 'the runner must report the documented job complete');

    jetpack.remove(jobsDir);
  });

  test('the-documented-job-is-authored-under-src', async () => {
    // Consumers are src-first: `dist/` is staged output, so a doc naming
    // the runtime path teaches an edit that the next build wipes.
    const doc = jetpack.read(ROUTES_DOC);
    const heading = doc.indexOf(HEADING);
    const recipe = doc.slice(heading, doc.indexOf('```', doc.indexOf('```javascript', heading) + 3));

    assert.match(recipe, /src\/hooks\/cron\/daily\//, 'the cron recipe must name the AUTHORED path (src/hooks/cron/daily/)');
  });
});
