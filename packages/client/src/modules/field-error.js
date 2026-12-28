/**
 * The error of one form field: its text under the field, and both tied together for a
 * screen reader, which then says that the field is wrong and why. FormManager's own.
 */
import { fieldsNamed } from './form-fields.js';

// How many error texts have an id of ours, so no two on a page share one
let named = 0;

/**
 * @param {HTMLFormElement} $form
 * @param {string} fieldName
 * @returns {{ $fields: HTMLElement[], isGroup: boolean, $home: HTMLElement|undefined }} the field, or every
 *   radio of a group, and what holds the text: a box's own `.form-check`, the last radio's, any other field's parent
 */
function partsOf($form, fieldName) {
  const $named = fieldsNamed($form, fieldName);
  const isGroup = $named[0]?.type === 'radio';
  const $fields = isGroup ? $named : $named.slice(0, 1);
  const $last = $fields[$fields.length - 1];
  const $check = ['checkbox', 'radio'].includes($last?.type) ? $last.closest('.form-check') : null;

  return { $fields, isGroup, $home: $check || $last?.parentElement };
}

/** Name the text among what describes each field, or take it out again. What the page wrote there stays. */
function describe($fields, id, isShown) {
  $fields.forEach(($field) => {
    const ids = ($field.getAttribute('aria-describedby') ?? '').split(/\s+/).filter((one) => one && one !== id);

    if (isShown) {
      ids.push(id);
    }

    if (ids.length > 0) {
      $field.setAttribute('aria-describedby', ids.join(' '));
    } else {
      $field.removeAttribute('aria-describedby');
    }
  });
}

/**
 * Show an error on a field. A name the form has no field of draws nothing.
 * @param {HTMLFormElement} $form
 * @param {string} fieldName
 * @param {string} message
 */
export function showFieldError($form, fieldName, message) {
  const { $fields, isGroup, $home } = partsOf($form, fieldName);

  if ($fields.length === 0) {
    return;
  }

  // A group of radios is not highlighted, and one radio takes no `aria-invalid`
  if (!isGroup) {
    const [$field] = $fields;
    $field.classList.add('is-invalid');
    $field.setAttribute('aria-invalid', 'true');

    // Bootstrap needs `.has-validation` on the wrapping `.input-group`: the
    // appended `.invalid-feedback` takes `:last-child` from a trailing button (the
    // password toggle), and without the class its right corners go square.
    $field.closest('.input-group')?.classList.add('has-validation');
  }

  let $feedback = $home.querySelector('.invalid-feedback');
  if (!$feedback) {
    $feedback = document.createElement('div');
    $feedback.className = 'invalid-feedback';
    $home.appendChild($feedback);
  }

  $feedback.id ||= `field-error-${(named += 1)}`;
  $feedback.textContent = message;
  $feedback.style.display = 'block';
  describe($fields, $feedback.id, true);
}

/**
 * Take a field's error away: it is right again, or about to be checked anew.
 * @param {HTMLFormElement} $form
 * @param {string} fieldName
 */
export function clearFieldError($form, fieldName) {
  const { $fields, $home } = partsOf($form, fieldName);

  $fields.forEach(($field) => {
    $field.classList.remove('is-invalid');
    $field.removeAttribute('aria-invalid');
  });

  const $feedback = $home?.querySelector('.invalid-feedback');
  if ($feedback) {
    $feedback.style.display = 'none';
    describe($fields, $feedback.id, false);
  }
}
