/**
 * The keyboard focus of one form while it is sent: its controls are disabled then, which takes
 * the focus away, and a keyboard starts again at the top of the page. FormManager's own.
 *
 * A focus the person has moved since the work began stays where they put it.
 */
export class FormFocus {
  /** @param {HTMLFormElement} $form */
  constructor($form) {
    this.$form = $form;

    // What had the focus in the form as its work began, or null
    this._$held = null;

    // The line a form that is closed for good says so in, or null (giveBack)
    this._$closed = null;
  }

  /** Note what has the focus, right before the form's controls are disabled. */
  hold() {
    this._$held = this.$form.contains(document.activeElement) ? document.activeElement : null;
  }

  /** @returns {boolean} whether the person has moved the focus since the form's work began */
  isMoved() {
    return ![document.body, null, this._$held].includes(document.activeElement);
  }

  /**
   * Put the focus on what took the form's place.
   * @param {HTMLElement|null} $element
   */
  moveTo($element) {
    if (!this.isMoved()) {
      $element?.focus();
    }
  }

  /**
   * Put the focus back on what had it, once the form's work is over.
   * @param {string|null} closedText - what the buttons of a form that is closed for good say. They
   *   stay disabled, so the focus goes to the same words in a line of their own, which is drawn nowhere
   */
  giveBack(closedText) {
    if (this.isMoved() || !this._$held) {
      return;
    }

    let $target = this._$held;

    if (closedText !== null) {
      $target = document.createElement('span');
      $target.className = 'visually-hidden';
      $target.tabIndex = -1;
      $target.textContent = closedText;
      this.$form.append($target);
      this._$closed = $target;
    }

    $target.focus({ preventScroll: true });
  }

  /** Take that line away again: the form is open for another submit. */
  reopen() {
    this._$closed?.remove();
    this._$closed = null;
  }
}
