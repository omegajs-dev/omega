/**
 * The ONE way a value is written into a page's script. `<` is the only letter that can
 * end a script or open a comment in it, so every `<` is written as the code JSON has for
 * it, and the value reads there exactly as it was. @omega.js/template-kit's `omega_jsonify`
 * and `omega_json_escape` filters answer with this, and so do @omega.js/web's production
 * build and the vert document.
 */

/**
 * A value as JSON a script can hold.
 *
 * @param {*} value - a missing one is `null`
 * @param {number} [indent=0] - spaces per level, 0 for one line
 * @returns {string}
 */
export function scriptJson(value, indent = 0) {
  return JSON.stringify(value === undefined ? null : value, null, indent).replace(/</g, '\\u003c');
}
