/**
 * safe-evaluate: a number of milliseconds as the config may write it, a sum in a text such as
 * `'1000 * 60'`.
 */

/**
 * Work out a sum.
 * @param {*} str - the sum: numbers, `*`, `+`, `-`, `/` and brackets
 * @returns {*} its number, and anything that is no such sum as it is
 */
export function safeEvaluate(str) {
  if (typeof str !== 'string') return str;

  // Only allow numbers, *, +, -, /, parentheses, and whitespace
  if (!/^[\d\s\*\+\-\/\(\)]+$/.test(str)) {
    console.warn('Invalid expression format:', str);
    return str;
  }

  try {
    // Use Function constructor instead of eval for safer evaluation
    return new Function(`return ${str}`)();
  } catch (e) {
    console.warn('Failed to evaluate expression:', str, e);
    return str;
  }
}
