/**
 * The ONE merge rule for every object built from levels, the more specific level winning:
 *
 *   - Plain objects merge key by key; every other value REPLACES, the value itself: a later
 *     payment.products array wins whole, and a class instance is never taken apart.
 *   - `null` replaces, so a more specific level can null-out a value.
 *   - An `undefined` value is skipped. `deepMerge` also skips a falsy LAYER, so a caller
 *     passes an optional layer without guarding; `mergeValue` merges two values.
 *   - A key named `__proto__` is an ordinary key: every copy is built from entries, never
 *     by assignment, which would set the copy's prototype.
 *   - Inputs are never mutated. docs/shared/config.md § merge rules.
 */

// Plain is an object whose prototype is null or the root one, of any realm: an array, a Date,
// a Buffer and every other class instance sit at least one prototype further down
function isPlainObject(value) {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  const prototype = Object.getPrototypeOf(value);

  return prototype === null || Object.getPrototypeOf(prototype) === null;
}

function clone(value) {
  if (Array.isArray(value)) {
    return value.map(clone);
  }

  if (isPlainObject(value)) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, clone(item)]));
  }

  return value;
}

/**
 * The rule on two values: `over` wins unless it is undefined, and two plain objects merge
 * key by key into a fresh object. Never clones, so an untouched branch is shared.
 * @param {*} base - The less specific value.
 * @param {*} over - The more specific value.
 * @returns {*} The merged value.
 */
function mergeValue(base, over) {
  if (over === undefined) {
    return base;
  }

  if (!isPlainObject(base) || !isPlainObject(over)) {
    return over;
  }

  const merged = Object.entries(over)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => [key, mergeValue(Object.hasOwn(base, key) ? base[key] : undefined, value)]);

  return { ...base, ...Object.fromEntries(merged) };
}

/**
 * Deep-merge config layers; later layers win.
 * @param {...(object|null|undefined)} layers - Config layers, lowest precedence first. Falsy layers are skipped.
 * @returns {object} A new object that shares nothing with its inputs but a class instance (a Date, a Buffer).
 */
function deepMerge(...layers) {
  return clone(layers.filter(Boolean).reduce(mergeValue, {}));
}

/**
 * A copy with every null-valued key left out, for a writer whose format has no null
 * (a plist, a browser manifest): a null in a merged result means "no value".
 * @param {*} value - A merged value.
 * @returns {*} The copy.
 */
function withoutNulls(value) {
  if (Array.isArray(value)) {
    return value.map(withoutNulls);
  }

  if (!isPlainObject(value)) {
    return value;
  }

  return Object.fromEntries(Object.entries(value)
    .filter(([, item]) => item !== null)
    .map(([key, item]) => [key, withoutNulls(item)]));
}

module.exports = { deepMerge, mergeValue, withoutNulls, isPlainObject };
