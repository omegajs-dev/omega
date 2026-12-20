/**
 * The ONE merge rule for every object built from levels, the more specific level winning:
 *
 *   - Plain objects merge key by key; every other value REPLACES. A later
 *     payment.products array wins whole, never concatenates.
 *   - `null` replaces, so a more specific level can null-out a value.
 *   - An `undefined` value is skipped. `deepMerge` also skips a falsy LAYER, so a caller
 *     passes an optional layer without guarding; `mergeValue` merges two values.
 *   - Inputs are never mutated. docs/shared/config.md § merge rules.
 */

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function clone(value) {
  if (Array.isArray(value)) {
    return value.map(clone);
  }

  if (isPlainObject(value)) {
    const copy = {};
    Object.keys(value).forEach((key) => {
      copy[key] = clone(value[key]);
    });
    return copy;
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

  const merged = { ...base };
  Object.keys(over).forEach((key) => {
    if (over[key] !== undefined) {
      merged[key] = mergeValue(base[key], over[key]);
    }
  });

  return merged;
}

/**
 * Deep-merge config layers; later layers win.
 * @param {...(object|null|undefined)} layers - Config layers, lowest precedence first. Falsy layers are skipped.
 * @returns {object} A new object that shares no references with its inputs.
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

  const copy = {};
  Object.keys(value).forEach((key) => {
    if (value[key] !== null) {
      copy[key] = withoutNulls(value[key]);
    }
  });

  return copy;
}

module.exports = { deepMerge, mergeValue, withoutNulls, isPlainObject };
