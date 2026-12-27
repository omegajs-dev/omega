/**
 * What a slow answer may still fill: nothing, once a newer one was asked for in its place.
 */

/**
 * Tell the newest of several questions from the ones before it.
 * @returns {function(): (function(): boolean)} begins one, and answers whether it is still the newest
 */
export function newestOnly() {
  let begun = 0;

  return () => {
    begun += 1;

    const own = begun;

    return () => own === begun;
  };
}

/**
 * The same for what a dialog asks while it is open, the load of its record or its save: a close
 * ends the question too, so a slow answer never fills or closes the dialog of the next record.
 * @param {string} dialogId
 * @returns {function(): (function(): boolean)} begins one, and answers whether the dialog has stood open since
 */
export function newestOpening(dialogId) {
  const begin = newestOnly();

  return () => {
    // The same listener each time, so the dialog has it once
    document.getElementById(dialogId).addEventListener('hide.bs.modal', begin);

    return begin();
  };
}
