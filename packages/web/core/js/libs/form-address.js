/**
 * The address of a form that sends nothing to a server and goes to a page with what was typed,
 * as a browser's own `method="get"` form does. FormManager on that page fills its fields from it.
 */
import { fieldsByName } from '@omega.js/client/modules/form-fields.js';

/**
 * The address with each filled field as a parameter, beside the ones it has already. A box that
 * is not ticked is left out, and a group of them has one parameter for each that is.
 * @param {string} address - a page's path or a whole link
 * @param {object} data - the fields as FormManager hands them to a `submit` handler
 * @returns {string}
 */
export function addressWithFields(address, data) {
  const [, page, query, anchor = ''] = address.match(/^([^?#]*)(\?[^#]*)?(#.*)?$/);
  const params = new URLSearchParams(query);

  for (const [name, value] of Object.entries(fieldsByName(data))) {
    const values = valuesOf(value);

    if (values.length > 0) {
      params.delete(name);
      values.forEach((each) => params.append(name, each));
    }
  }

  const fields = params.toString();

  return `${page}${fields ? `?${fields}` : ''}${anchor}`;
}

// What of a field is sent: each ticked value of a group, else what is filled in
function valuesOf(value) {
  if (value?.constructor === Object) {
    return Object.keys(value).filter((each) => value[each]);
  }

  return [value].flat().filter((each) => ![null, undefined, '', false].includes(each));
}
