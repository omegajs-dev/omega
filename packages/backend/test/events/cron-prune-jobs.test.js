/**
 * Test: the nightly job that removes background jobs, which hold a person's own words: each that
 * came in more than 7 days ago goes, whatever became of it, and a younger one stays.
 *
 * The real job over a project of the case's own on the emulator (_jobs-lane.js). What it does with
 * the files of a job is background-job-files.test.js's.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { stamp } = require('@omega.js/client/modules/stamp.js');
const { jobsLane, jobDoc } = require('../lib/_jobs-lane.js');

const DAY = 24 * 60 * 60;

/** A job that came in <days> ago, and was written again since. */
const cameIn = (id, days, status) => ({
  [`background-jobs/${id}`]: jobDoc(id, { status, use: null, metadata: { created: stamp(Math.floor(Date.now() / 1000) - (days * DAY)), updated: stamp(), completed: null, tag: 'the-start' } }),
});

describe('the nightly clean-up of background jobs', () => {
  test('removes those of 8 days, however they ended, and leaves those of 6', async (t) => {
    const lane = await jobsLane(t, { docs: { ...cameIn('old', 8, 'completed'), ...cameIn('old-failed', 8, 'failed'), ...cameIn('young', 6, 'completed') } });

    await lane.prune();

    assert.deepStrictEqual((await lane.jobs()).map(({ id }) => id), ['young']);
  });
});
