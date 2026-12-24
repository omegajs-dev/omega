/**
 * The one spelling of a config path: keys joined with `.`, a list position in
 * brackets (`seo.github.content[0].org`). Every walker that reports a path
 * builds it here, `pathSteps` is the one parser that reads it back,
 * `getAtPath` is the one reader of a value at a path, `offAt` the one walk to
 * the line that turns a path off, and `findKeyPaths` the one search for keys by
 * name.
 */

const { isPlainObject } = require('./merge.js');

/**
 * The path of a key under a parent path.
 * @param {string} parent - The parent's path, '' at the root.
 * @param {string} key
 * @returns {string} e.g. 'seo.github'
 */
function keyPath(parent, key) {
  return parent ? `${parent}.${key}` : key;
}

/**
 * The path of a list item under its list's path.
 * @param {string} parent - The list's path.
 * @param {number} index
 * @returns {string} e.g. 'seo.github.content[0]'
 */
function itemPath(parent, index) {
  return `${parent}[${index}]`;
}

/**
 * The steps of a path as the walkers report it, a list position a number.
 * @param {string} path - e.g. 'seo.github.content[0].org'.
 * @returns {Array<string|number>} e.g. ['seo', 'github', 'content', 0, 'org'].
 */
function pathSteps(path) {
  return path.split('.').flatMap((segment) => {
    const [key, ...positions] = segment.split('[');
    return [key, ...positions.map((position) => Number(position.slice(0, -1)))];
  });
}

/**
 * The path of a list of steps, the inverse of pathSteps: a number step a list position.
 * @param {Array<string|number>} steps - e.g. ['seo', 'github', 'content', 0, 'org'].
 * @returns {string} e.g. 'seo.github.content[0].org'.
 */
function spellSteps(steps) {
  return steps.reduce((spelled, step) => (typeof step === 'number' ? itemPath(spelled, step) : keyPath(spelled, step)), '');
}

const MATCHER_SEGMENT = /^([^[]+)\[([A-Za-z0-9_$]+)=([^\]]*)\]$/;
const POSITION_SEGMENT = /^[^[]+(\[\d+\])+$/;

/**
 * Parse a dot-path into walk steps. A `name[key=value]` segment expands to a
 * key step plus an array-matcher step, a `name[0]` segment to a key step plus
 * a position step. A bare `0` segment is a plain key like any other.
 * @param {string} path - e.g. 'payment.products[id=plus].stripe.productId'
 * @returns {Array<{ type: 'plain', name: string } | { type: 'match', key: string, value: string } | { type: 'position', index: number }>}
 */
function parsePath(path) {
  const steps = [];
  for (const raw of path.split('.')) {
    const matcher = raw.match(MATCHER_SEGMENT);
    if (matcher) {
      steps.push({ type: 'plain', name: matcher[1] });
      steps.push({ type: 'match', key: matcher[2], value: matcher[3] });
    } else if (POSITION_SEGMENT.test(raw)) {
      const [name, ...positions] = pathSteps(raw);
      steps.push({ type: 'plain', name });
      positions.forEach((index) => steps.push({ type: 'position', index }));
    } else {
      steps.push({ type: 'plain', name: raw });
    }
  }
  return steps;
}

/**
 * The one config path reader: [0] positions index arrays, [key=value] matchers
 * select array elements, and a plain key on an array reads nothing. Only what
 * the config itself holds is read, never an inherited property.
 * @param {*} parsed - A parsed config, or any part of one.
 * @param {string} path - e.g. 'payment.products[id=plus].stripe.productId'
 * @returns {*} The value, or undefined when any step is missing.
 */
function getAtPath(parsed, path) {
  let current = parsed;
  for (const step of parsePath(path)) {
    if (current === null || current === undefined) {
      return undefined;
    }
    if (step.type === 'match') {
      if (!Array.isArray(current)) {
        return undefined;
      }
      current = current.find((element) => isPlainObject(element) && Object.hasOwn(element, step.key) && String(element[step.key]) === step.value);
    } else if (step.type === 'position') {
      current = Array.isArray(current) ? current[step.index] : undefined;
    } else {
      current = Array.isArray(current) || !Object.hasOwn(current, step.name) ? undefined : current[step.name];
    }
  }
  return current;
}

/**
 * The line that takes a path away: its first step, from the top, that holds `false` or `null`.
 * @param {*} config - A parsed config.
 * @param {string} path - e.g. 'marketing.newsletter.providers.beehiiv'
 * @returns {{ path: string, value: false|null }|null} That step, or null when none does.
 */
function offAt(config, path) {
  const steps = pathSteps(path);
  const off = steps
    .map((step, index) => spellSteps(steps.slice(0, index + 1)))
    .map((at) => ({ path: at, value: getAtPath(config, at) }))
    .find(({ value }) => value === false || value === null);

  return off || null;
}

/**
 * The path of every key a config holds whose NAME passes a test, at any depth.
 * @param {*} object - A parsed config, or any part of one.
 * @param {(key: string) => boolean} matches - The test of a key's name.
 * @returns {string[]} The paths, in config order (a list position `list[0]`).
 */
function findKeyPaths(object, matches) {
  const found = [];

  const walk = (node, path) => {
    if (Array.isArray(node)) {
      node.forEach((item, index) => walk(item, itemPath(path, index)));
      return;
    }
    if (!isPlainObject(node)) return;

    Object.keys(node).forEach((key) => {
      const childPath = keyPath(path, key);
      if (matches(key)) found.push(childPath);
      walk(node[key], childPath);
    });
  };

  walk(object, '');
  return found;
}

module.exports = { keyPath, itemPath, pathSteps, spellSteps, parsePath, getAtPath, offAt, findKeyPaths };
