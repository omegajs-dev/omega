/**
 * What the suites of `omega.jobs` share: a job's document as the backend writes it, what a page is
 * told of one, and the page modules that keep what a callback heard.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { stamp } = require('@omega.js/account/stamp');

// What a page of the jobs suites loads: page/write-out.js as `page`, and what signs somebody in as `auth`.
const JOB_MODULES = { page: path.join(__dirname, 'page', 'write-out.js'), auth: path.join(__dirname, 'page', 'auth.js') };

/**
 * A job as the backend stores it, `fields` laid over one of a visitor that waits.
 * @param {string} id - Its id.
 * @param {object} [fields] - `data`, `progress` and `result` as the values they are: each is stored as JSON.
 * @returns {object} The document.
 */
function jobDoc(id, { data = { topic: 'Bees' }, progress = null, result = null, ...fields } = {}) {
  const asStored = (value) => (value === null ? null : JSON.stringify(value));

  return {
    id,
    name: 'essay',
    owner: null,
    status: 'pending',
    data: asStored(data),
    files: null,
    progress: asStored(progress),
    result: asStored(result),
    error: null,
    use: null,
    retryCount: 0,
    metadata: { created: stamp(), updated: stamp(), completed: null, tag: 'the-start' },
    ...fields,
  };
}

/** What a page is told of a job, `fields` laid over one that waits. */
const told = (id, fields = {}) => ({ id, status: 'pending', progress: null, result: null, error: null, ...fields });

// The parts of a job that says how far it is, by what each part is: no text to write out in them.
const COUNTS = {
  'a number': [5, 8, 15],
  'an object with numbers': [{ done: 3, of: 10 }, { done: 4, of: 10 }, { done: 10, of: 10 }],
};

/**
 * That a page hears each change of a job's parts once and whole, and nothing between two of them.
 * @param {object} page
 * @param {Array} page.parts - The parts, one after the other.
 * @param {(fields: object) => Promise<void>} page.write - Stores how the job stands.
 * @param {(count: number) => Promise<object[]>} page.hears - Waits for so many states, and answers them all.
 */
async function assertEachOnce({ parts, write, hears }) {
  const steps = [
    { status: 'processing' },
    ...parts.map((progress) => ({ status: 'processing', progress })),
    { status: 'completed', progress: parts.at(-1), result: 'Done' },
  ];

  await hears(1);
  for (const [at, step] of steps.entries()) {
    await write(step);
    await hears(at + 2);
  }

  assert.deepStrictEqual(
    (await hears(steps.length + 1)).map(({ status, progress }) => ({ status, progress })),
    [{ status: 'pending' }, ...steps].map(({ status, progress = null }) => ({ status, progress })),
  );
}

module.exports = { JOB_MODULES, COUNTS, jobDoc, told, assertEachOnce };
