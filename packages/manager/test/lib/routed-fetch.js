/**
 * routedFetch(bases): a real `fetch` for addresses production builds itself and no
 * machine here answers (`https://api.<brand host>`, Google's API hosts). Each host goes
 * to the server on this machine that stands at it, path and query as asked.
 */

// Taken as the file loads: emulator-projects.js later puts a routed one in the global's place
const { fetch: realFetch } = globalThis;

/**
 * @param {Object<string, string>} bases - Per host asked for, the local address that answers it
 * @returns {typeof fetch} A host `bases` does not name rejects, so no case leaves the machine
 */
function routedFetch(bases) {
  return async (input, init) => {
    const { host, pathname, search } = new URL(input);
    if (!(host in bases)) throw new Error(`the test asked ${host}, which none of its servers answers`);
    return realFetch(`${bases[host]}${pathname}${search}`, init);
  };
}

module.exports = { realFetch, routedFetch };
