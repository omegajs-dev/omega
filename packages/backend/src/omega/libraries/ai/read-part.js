/**
 * read-part: the value of a JSON text that may break off anywhere, for an answer that is still
 * being written. All in it is whole but for a text, which is handed over as far as it goes.
 */

// A text from its first quote on: whole letters and whole escapes, and its last quote if it is there
const TEXT = /"((?:[^"\\\u0000-\u001f]+|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*)("?)/y;
const WORD = /-?\d[\d.eE+-]*|true|false|null/y;

// The first half of a sign that takes two, such as an emoji
const HALF_SIGN = /[\ud800-\udbff]$/;

/**
 * Read a JSON text as far as it goes. A number or a word such as `true` counts once the next
 * sign shows that it is over, and a field once its value has begun. The reading ends at a sign
 * JSON does not know, as if the text broke off there.
 * @param {string} json - from the first sign of the value on; what follows it is not read
 * @returns {*} the value, or undefined when nothing is there yet
 */
function readPart(json) {
  let at = 0;
  let isCut = false;

  const cut = () => { isCut = true; };

  // The next sign that is no space, undefined at the end
  function next() {
    while (/\s/.test(json[at] ?? '')) at += 1;

    return json[at];
  }

  // What a pattern finds right here
  function take(pattern) {
    pattern.lastIndex = at;
    const found = pattern.exec(json);
    at += found?.[0].length ?? 0;

    return found;
  }

  function text() {
    const [, letters, end] = take(TEXT);
    const read = JSON.parse(`"${letters}"`);

    if (end) {
      return read;
    }

    cut();
    return read.replace(HALF_SIGN, '') || undefined;
  }

  function word() {
    const [found] = take(WORD) ?? [];

    if (!found || at === json.length) {
      return cut();
    }

    try {
      return JSON.parse(found);
    } catch {
      return cut();
    }
  }

  // A list's items, or an object's fields, up to its last bracket
  function group(end, item) {
    const items = [];
    at += 1;

    while (!isCut && next() !== end) {
      const read = item();

      if (read !== undefined) {
        items.push(read);
      }

      if (!isCut && next() === ',') {
        at += 1;
      } else if (next() !== end) {
        cut();
      }
    }

    at += 1;

    return isCut && !items.length ? undefined : items;
  }

  function field() {
    const name = next() === '"' ? text() : cut();

    if (isCut || next() !== ':') {
      return cut();
    }

    at += 1;
    const read = value();

    return read === undefined ? undefined : [name, read];
  }

  function value() {
    const sign = next();

    if (sign === '"') {
      return text();
    }

    if (sign === '[') {
      return group(']', value);
    }

    if (sign === '{') {
      const fields = group('}', field);

      return fields && Object.fromEntries(fields);
    }

    return word();
  }

  return value();
}

module.exports = { readPart };
