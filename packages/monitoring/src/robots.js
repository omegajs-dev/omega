/**
 * robots: the browsers no person sits at. What happens in one is no visit and no error of
 * a user's, so nothing of it is reported or recorded.
 */

/** Lighthouse audits every error it can provoke: none of it is a real user's. */
function isLighthouse() {
  try {
    return typeof navigator !== 'undefined' && navigator.userAgent?.includes('Lighthouse');
  } catch (e) {
    return false;
  }
}

/** Selenium/Puppeteer/Playwright: an e2e run's errors are the run's, not production's. */
function isAutomatedBrowser() {
  try {
    return typeof navigator !== 'undefined' && navigator.webdriver === true;
  } catch (e) {
    return false;
  }
}

module.exports = { isLighthouse, isAutomatedBrowser };
