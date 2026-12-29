// The /token page: the ONE page a program signs in through. The brand's desktop app
// and its browser extension get a sign-in token, an OAuth program (the MCP sign-in)
// a code. Each is asked for with the same question, every time, and nothing is made
// or sent before the person presses "Allow".
import omega from '@omega.js/web/runtime';
import { replaceChildren } from '@omega.js/client/modules/dom.js';
import { isLoopback } from '@omega.js/client/modules/loopback.js';
import { PERSON_CHANGED, WAKEUP_ROUTE } from '@omega.js/client/modules/request.js';
import { shownLink } from '@omega.js/client/modules/shown-link.js';
import { forgetSignIn } from '__main_assets__/js/libs/auth/arrival.js';
import { followReturnUrl, readReturnUrl, switchAccount } from '__main_assets__/js/libs/auth/return-url.js';
import { isStillHere } from '__main_assets__/js/libs/auth/somebody-else.js';
import { createLogger } from '__main_assets__/js/libs/logger.js';

const logger = createLogger('token');

// What the page says when nobody is signed in to answer for
const NOT_SIGNED_IN = 'Nobody is signed in. Please sign in first.';

/** Whether an OAuth program opened this address. Its names are OAuth's own. */
function isOauth(params) {
  return params.get('mcp') === 'true';
}

/**
 * Who is asking, read from the address the answer goes to and never from a name the
 * program gave itself, since anyone can claim one.
 * @param {string|URL} url - this page's address
 * @returns {{ kind: 'app'|'extension'|'site', label: string }}
 */
export function whoAsks(url) {
  const { searchParams } = new URL(url);
  const { id, name } = omega.config.brand;
  const address = searchParams.get(isOauth(searchParams) ? 'redirect_uri' : 'returnUrl');

  if (!address) {
    return { kind: 'extension', label: `the ${name} browser extension` };
  }

  const program = new URL(address, window.location.origin);

  // In development the app listens on this computer, its scheme not being registered
  // there. An OAuth program there is any program, so it is named by its host.
  const isApp = program.protocol === `${id}:`
    || (omega.isDevelopment() && isLoopback(program) && program.origin !== window.location.origin);

  if (isApp && !isOauth(searchParams)) {
    return { kind: 'app', label: `the ${name} app` };
  }

  return { kind: 'site', label: program.host };
}

/**
 * Whether an OAuth program may be answered at this address: `https`, or this
 * computer itself, which is the MCP standard's own rule.
 */
function isOauthAddress(address) {
  try {
    const url = new URL(address);

    return url.protocol === 'https:' || (url.protocol === 'http:' && isLoopback(url));
  } catch (e) {
    return false;
  }
}

/** Why the address this page was opened with is refused, or null when it is not. */
function refusalOf(params) {
  if (isOauth(params) && !params.get('redirect_uri')) {
    return 'Missing redirect_uri for MCP OAuth flow';
  }

  const refused = (isOauth(params) && !isOauthAddress(params.get('redirect_uri')))
    || (params.has('returnUrl') && !readReturnUrl());

  return refused ? 'Invalid redirect URL' : null;
}

// Module
export default function () {
  // Warm the backend before the auth wait below: a token is one backend call away
  // once the person says yes. A desktop app and an extension sign in here too, so
  // it is their first-launch cold start as well.
  omega.request(WAKEUP_ROUTE, { wakeup: true });

  // Whoever is here signed in for a program, whatever they answer it, not to stay on this site
  forgetSignIn();

  const $ask = document.getElementById('token-ask');
  const $question = document.getElementById('token-question');
  const $who = document.getElementById('token-who');
  const $account = document.getElementById('token-account');
  const $allow = document.getElementById('token-allow');
  const $cancel = document.getElementById('token-cancel');
  const $switch = document.getElementById('token-switch');
  const $status = document.getElementById('token-status');
  const $error = document.getElementById('token-error');
  const $errorMessage = document.getElementById('token-error-message');
  const $spinner = document.getElementById('token-spinner');
  const $actions = document.getElementById('token-actions');
  const $retry = document.getElementById('token-retry');

  // Retry re-runs the whole flow: reloading re-attempts auth and asks again
  $retry?.addEventListener('click', () => window.location.reload());

  // The whole address travels on when the person switches account. A token that an earlier
  // "Allow" left in it is out by now (libs/auth/address-credentials.js).
  const url = new URL(window.location.href);
  const params = url.searchParams;

  // Set once the person has answered: the question never comes back on this page, unless
  // their "Allow" was refused (askAgain)
  let answered = false;

  // The account on screen in the question, null while the question is not there
  let askedFor = null;

  // Handle DOM ready
  omega.dom.ready()
  .then(() => {
    logger.log('Initialized.', isOauth(params) ? 'OAuth program' : 'App or extension', 'returnUrl:', shownLink(params.get('returnUrl')));

    // A page that holds this one in a frame could lead somebody to press "Allow"
    // without seeing it, so a frame gets no button at all
    if (window !== window.top) {
      showError('This page does not work inside another page. Open it in a tab of its own.', { actions: false });
      return;
    }

    const refusal = refusalOf(params);
    if (refusal) {
      showError(refusal);
      return;
    }

    $allow?.addEventListener('click', allow);
    $cancel?.addEventListener('click', cancel);
    $switch?.addEventListener('click', switchAccount);

    // Every state, not the first alone: the account can change in another tab while
    // the question stands, and the one shown is the one "Allow" acts for. Never a saved one
    omega.auth.listen({ saved: false }, ({ user }) => follow(user));
  });

  // Ask for this account, once the question may stand for it
  async function follow(user) {
    if (answered) {
      return;
    }

    // Should not happen since page requires auth, but just in case
    if (!user.authenticated) {
      showError(NOT_SIGNED_IN);
      return;
    }

    if (await isClearedFor(user)) {
      ask(user);
    }
  }

  // Whether the question may stand for this account: every app and every program signs in
  // here, so the person agrees to the terms first. One who has not is on the way to /agree
  // (core/js/core/auth.js), which leads back to this whole address.
  async function isClearedFor(user) {
    // Another account can come, or the person can answer, while the backend is asked. The answer
    // is looked at last: it can also come while another sign-in is waited for
    const isStillAsked = async () => await isStillHere(user.uid) && !answered;

    // The question of an account before this one would press "Allow" for this one
    if (!user.agreed) {
      takeDown();
      toggle($spinner, true);
    }

    try {
      return await omega.auth.settleTerms() && await isStillAsked();
    } catch (error) {
      logger.error('No answer about the terms:', error);

      if (await isStillAsked()) {
        showError(error.message);
      }

      return false;
    }
  }

  // Show the question, for the account that is signed in now
  function ask(user) {
    const { label } = whoAsks(url);
    logger.log('Asking for:', label);

    if ($who) {
      $who.textContent = label;
    }

    if ($account) {
      const $picture = document.createElement('img');
      $picture.className = 'rounded-circle flex-shrink-0 me-3';
      $picture.width = 40;
      $picture.height = 40;
      $picture.alt = '';
      $picture.src = user.profile.photoURL;

      const $name = document.createElement('div');
      $name.className = 'fw-semibold text-truncate';
      $name.textContent = user.profile.displayName;

      const $email = document.createElement('div');
      $email.className = 'small text-muted text-truncate';
      $email.textContent = user.email;

      const $names = document.createElement('div');
      $names.className = 'overflow-hidden';
      $names.append($name, $email);

      replaceChildren($account, $picture, $names);
    }

    clearStatus();
    toggle($spinner, false);
    toggle($error, false);
    toggle($actions, false);
    toggle($ask, true);

    // Once for each question: a later change of the same account leaves the person where they are
    if (askedFor !== user.uid) {
      $question?.focus();
    }

    askedFor = user.uid;
  }

  // Take the question off the page
  function takeDown() {
    askedFor = null;
    toggle($ask, false);
  }

  // Take the question down for good
  function answer() {
    answered = true;
    takeDown();
  }

  async function allow() {
    answer();
    toggle($spinner, true);

    try {
      await (isOauth(params) ? sendCode() : sendToken());
    } catch (error) {
      if (error.code === PERSON_CHANGED) {
        await askAgain(error);
        return;
      }

      logger.error('Error generating token:', error);
      showError(error.message || 'Failed to generate token. Please try again.');
    }
  }

  // Somebody else signed in while the question stood, so its "Allow" gave nothing away. Whoever
  // is here once no sign-in is on its way is asked anew, the same person come back included
  async function askAgain(error) {
    omega.utilities.showNotification(error.message, { type: 'warning', timeout: 8000 });
    clearStatus();

    const user = await omega.auth.getUser();

    answered = false;
    await follow(user);
  }

  // Nothing is given away. An OAuth program hears so the way OAuth says it.
  function cancel() {
    answer();

    if (isOauth(params)) {
      updateStatus('Redirecting...');
      answerOauth({ error: 'access_denied' });
      return;
    }

    updateStatus('Nothing was shared. You can close this page now.');
  }

  // An OAuth program: the person's Firebase ID token is the authorization code
  async function sendCode() {
    updateStatus('Completing authorization...');

    const code = await omega.auth.getIdToken(true);

    // The session ended while the question stood
    if (!code) {
      throw new Error(NOT_SIGNED_IN);
    }

    updateStatus('Redirecting...');
    answerOauth({ code });
  }

  // Send an OAuth program's own address its answer, with the `state` it came with
  function answerOauth(response) {
    const address = new URL(params.get('redirect_uri'));
    const state = params.get('state');

    Object.entries({ ...response, ...(state ? { state } : {}) })
      .forEach(([name, value]) => address.searchParams.set(name, value));

    offerAgain(address.href);
    window.location.href = address.href;
  }

  // The brand's own app and extension: a custom token from the backend
  async function sendToken() {
    updateStatus('Generating secure token...');

    const token = await generateCustomToken();

    // No address: the token stays in this page's own, where the extension's
    // background finds it and closes the tab
    if (!params.has('returnUrl')) {
      params.set('authToken', token);
      window.history.replaceState({}, '', url.toString());
      toggle($spinner, false);
      updateStatus('You can close this tab now.');
      return;
    }

    updateStatus('Redirecting...');
    offerAgain(followReturnUrl((destination) => {
      destination.searchParams.set('authToken', token);

      // LEGACY: Add the legacy payload shape for old desktop app deep links
      // TODO: Remove this call when legacy desktop app support is dropped
      _legacyTranslateTokenRedirect(destination, token);
    }));
  }

  // Generate custom token via @omega.js/backend API
  async function generateCustomToken() {
    const response = await omega.request('/omega/user/token', {
      method: 'POST',
      timeout: 60000,
      tries: 2,
    });

    // Extract token from response
    const token = response?.token;

    if (!token) {
      throw new Error('No token received from server');
    }

    return token;
  }

  // Offer the address again as a link after a delay, in case the page never left
  // (a custom protocol dialog somebody closed). It carries a credential: never log it.
  function offerAgain(address) {
    setTimeout(() => {
      updateStatus(`If you were not redirected, <a href="${omega.utilities.escapeHTML(address)}">click here to try again</a>.`, true);
    }, 3000);
  }

  // Show or hide one of the page's parts
  function toggle($element, shown) {
    $element?.classList.toggle('d-none', !shown);
  }

  // Update status message (rawHtml=true only when caller has pre-escaped the content)
  function updateStatus(message, rawHtml) {
    if (!$status) {
      return;
    }

    const $p = document.createElement('p');
    $p.className = 'text-muted small';

    if (rawHtml) {
      $p.innerHTML = message;
    } else {
      $p.textContent = message;
    }

    replaceChildren($status, $p);
  }

  // Empty the status, never hide it: a screen reader hears one only from an element that
  // was on the page before its text changed
  function clearStatus() {
    if ($status) {
      replaceChildren($status);
    }
  }

  // Show an error in place of everything else, with the retry / go-home actions
  function showError(message, { actions = true } = {}) {
    if ($errorMessage) {
      $errorMessage.textContent = message;
    }

    takeDown();
    clearStatus();
    toggle($spinner, false);
    toggle($error, true);
    toggle($actions, actions);
    $error?.focus();
  }

  // LEGACY: Add the legacy token shape for desktop app deep links
  // Legacy desktop apps read ?payload={"token":"X"} on custom protocol URLs, ADDED
  // alongside ?authToken=X (never replacing it): old apps read payload and ignore
  // authToken, modern apps (@omega.js/desktop) read authToken and ignore payload.
  // TODO: Remove this function AND its call above when legacy desktop app support is dropped
  function _legacyTranslateTokenRedirect(returnUrl, token) {
    if (returnUrl.protocol !== 'http:' && returnUrl.protocol !== 'https:') {
      returnUrl.searchParams.set('payload', JSON.stringify({ token: token }));
    }
  }
}
