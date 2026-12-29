/**
 * Save a file from its address, while the page stays as it is.
 */

/**
 * Open an address whose answer the browser saves. A hidden frame opens it: a navigation would ask
 * a person who has typed something into a form whether they want to leave.
 * @param {string} url
 */
export function saveFile(url) {
  const $iframe = document.createElement('iframe');

  $iframe.style.display = 'none';
  $iframe.src = url;
  document.body.appendChild($iframe);
}
