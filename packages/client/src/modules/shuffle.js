/**
 * The ONE shuffle of the stack: @omega.js/backend's articles take their feeds and links
 * through it, @omega.js/web's build its sample of a collection, and its account page the
 * reasons a person picks from.
 */

/**
 * A list in a random order that is even: each item has the same chance at each place
 * (Fisher-Yates). A `sort()` with a random answer favors some places over others.
 * @param {Array} list - Never changed.
 * @returns {Array} A new list of the same items.
 */
export function shuffle(list) {
  const shuffled = [...list];

  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }

  return shuffled;
}
