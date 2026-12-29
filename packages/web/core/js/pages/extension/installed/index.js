/**
 * Extension Installed Page JavaScript
 */

// Libraries
import omega from '@omega.js/web/runtime';
import { startSlideshow } from '__main_assets__/js/libs/steps-slideshow.js';

// Module
export default () => {
  return new Promise(async function (resolve) {
    // Initialize when DOM is ready
    await omega.dom.ready();

    setupSlideshow();

    // Resolve after initialization
    return resolve();
  });
};

// Setup slideshow
function setupSlideshow() {
  const $slideshow = document.querySelector('.steps-slideshow');

  if (!$slideshow) {
    return;
  }

  startSlideshow($slideshow);
}
