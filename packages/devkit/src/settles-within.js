/**
 * settlesWithin(promise, ms): a wait with an end. The timer goes with the answer,
 * so a wait that was won never holds the process open for the rest of its time.
 */

/**
 * @param {Promise<*>} promise - What is waited for; a rejection passes on.
 * @param {number} ms - How long it gets.
 * @returns {Promise<boolean>} Whether it resolved in that time.
 */
async function settlesWithin(promise, ms) {
  let timer;
  const late = new Promise((resolve) => { timer = setTimeout(resolve, ms, false); });
  try {
    return await Promise.race([promise.then(() => true), late]);
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { settlesWithin };
