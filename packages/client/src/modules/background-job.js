/**
 * background-job: what the backend, which runs a background job, and the page, which follows
 * it, both have to know. A leaf that touches no page, for the backend reads it too.
 */

// Where a job stands: its document's id is what a page follows
export const JOBS = 'background-jobs';

// The least time between two parts of a job. The page writes each one out for about as long
export const PART_SECONDS = 3;

/**
 * What stands in a job's document under `data`, `progress` or `result`, as the value it was. The
 * document holds it as JSON: Firestore refuses a list in a list, and sorts an object's fields.
 * @param {string|null} json
 * @returns {*} null for one that is not there yet
 */
export function readValue(json) {
  return json === null ? null : JSON.parse(json);
}

/**
 * What a page gets of a job.
 * @param {object} job - its document
 * @returns {{ id: string, status: string, progress: *, result: *, error: string|null }}
 */
export function shownJob({ id, status, progress, result, error }) {
  return { id, status, progress: readValue(progress), result: readValue(result), error };
}
