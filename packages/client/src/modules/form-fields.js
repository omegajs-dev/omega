/**
 * A form's fields and its data by field name.
 */
import { isPlainObject } from '@omega.js/config/merge';

/**
 * The fields of one name. The names are compared as text: one that comes from an address can hold
 * what no selector takes, a quote say.
 * @param {HTMLFormElement} $form
 * @param {string} name
 * @returns {HTMLElement[]} the field, each radio or checkbox of a group, or none
 */
export function fieldsNamed($form, name) {
  return [...$form.querySelectorAll('[name]')].filter(($field) => $field.getAttribute('name') === name);
}

/**
 * A form's data by field name, the other way round of what `FormManager` hands a handler, where
 * `user.email` is `{ user: { email } }`.
 * @param {object} data - nested, as `getData()` answers and `setData()` takes it
 * @param {string} [prefix] - the name of what `data` stands in
 * @returns {object} each value under its field's own name. An object of booleans alone is one
 *   group of checkboxes, each by its value, and stays whole
 */
export function fieldsByName(data, prefix = '') {
  const fields = {};

  for (const [key, value] of Object.entries(data)) {
    const name = prefix ? `${prefix}.${key}` : key;

    if (isPlainObject(value) && !Object.values(value).every((each) => typeof each === 'boolean')) {
      Object.assign(fields, fieldsByName(value, name));
    } else {
      fields[name] = value;
    }
  }

  return fields;
}
