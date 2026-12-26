/**
 * The account document a page case gives its signed-in person unless it is about
 * another one: signed up, agreed to the terms, and seen after any sign-in of the
 * case, so the page has nothing left to send the backend by itself. Node seeds it
 * on an emulator, and a page module hands it to the client. `FINISHED` is the part
 * of it that says the person signed up and agreed.
 */
const { stamp } = require('@omega.js/account/stamp');

const HOUR = 60 * 60 * 1000;

const FINISHED = { flags: { signupProcessed: true }, consent: { legal: { status: 'granted' } } };

/**
 * @param {object} [document] - What the case's account holds beside it, or in its place.
 * @returns {object}
 */
function settledDoc(document = {}) {
  return { ...FINISHED, metadata: { updated: stamp(new Date(Date.now() + HOUR)) }, ...document };
}

module.exports = { FINISHED, settledDoc };
