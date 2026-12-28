/**
 * The error a form shows under a field of its own.
 * @param {string} form - The form's selector.
 * @returns {string|null} Its text as the person reads it, null when nothing is wrong.
 */
export function errorIn(form) {
  const $errors = [...document.querySelectorAll(`${form} .invalid-feedback`)];
  return $errors.find(($error) => $error.checkVisibility())?.textContent ?? null;
}
