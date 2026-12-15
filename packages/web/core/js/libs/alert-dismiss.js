// The site alerts' dismiss: the × on a `.main-alert` closes it. Registered ONCE,
// from core/js/main.js, before any page module runs, and delegated off
// `document`, so an alert stays pure markup: the ones
// `core/_includes/core/body.html` ships and any a theme injects need no wiring.

export function setupAlertDismiss() {
  document.addEventListener('click', (event) => {
    const $close = event.target.closest('.main-alert-close');

    if (!$close) {
      return;
    }

    const $alert = $close.closest('.main-alert');

    if (!$alert) {
      return;
    }

    event.preventDefault();

    // `hidden` is how the alerts ship (body.html stamps it on every one), so
    // dismissing puts an alert back exactly where it started — whatever raised
    // it can raise it again.
    $alert.hidden = true;
  });
}
