/**
 * What of a form's data may stand in the console of a developer's computer: all of it but the
 * value of a secret field. FormManager's own, on a dev build alone.
 */
import { isPlainObject } from '@omega.js/config/merge';
import { isSecretKey } from '@omega.js/config/secrets';

const HIDDEN = '[hidden]';

/**
 * A copy of a form's data with `[hidden]` in place of each secret value. An empty one stays
 * empty, so a missing password can still be seen.
 * @param {object} data - by field name, nested or dotted
 * @param {Set<string>} passwords - the names of the password fields, secret whatever they are called
 * @returns {object}
 */
export function hideSecrets(data, passwords) {
  const shown = (value, name) => {
    if (isPlainObject(value)) {
      return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, shown(inner, name ? `${name}.${key}` : key)]));
    }

    if (Array.isArray(value)) {
      return value.map((each) => shown(each, name));
    }

    return value && (passwords.has(name) || isSecretKey(name.split('.').pop())) ? HIDDEN : value;
  };

  return shown(data, '');
}
