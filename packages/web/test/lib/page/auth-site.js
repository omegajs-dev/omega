/**
 * The page half of lib/auth-site.js: what every page of that site runs by itself
 * as it loads, in the order a built page's scripts do: the client, the page
 * guard, then the page's own module. A case asks the client at `window.__omega`.
 */
import omega from '@omega.js/web/runtime';
import { analytics } from '@omega.js/client/modules/analytics.js';
import guard from '../../../core/js/core/auth.js';
import devPalette from '../../../core/js/core/dev-palette.js';
import signin from '../../../core/js/pages/signin/index.js';
import signup from '../../../core/js/pages/signup/index.js';
import reset from '../../../core/js/pages/reset/index.js';
import token from '../../../core/js/pages/token/index.js';
import agree from '../../../core/js/pages/agree/index.js';
import checkout from '../../../core/js/pages/payment/checkout/index.js';
import confirmation from '../../../core/js/pages/payment/confirmation/index.js';
import { answerAccount } from './recorders.js';

const PAGES = {
  '/signin': signin,
  '/signup': signup,
  '/reset': reset,
  '/token': token,
  '/agree': agree,
  '/payment/checkout': checkout,
  '/payment/confirmation': confirmation,
};

// Where the tab keeps each event its pages counted, from one page to the next.
const COUNTED = 'case:counted';

/** The account's document as the case answers it. */
async function readAccount(uid) {
  try {
    return await (await fetch(`/case/account?uid=${encodeURIComponent(uid)}`)).json();
  } catch {
    // The page is being left, which ends its requests: nothing reads this one's answer
    return new Promise(() => {});
  }
}

/** Keep each event the pages count, as its name and what it carries. */
function count() {
  const { event } = analytics;
  analytics.event = (name, params, ...rest) => {
    sessionStorage.setItem(COUNTED, JSON.stringify([...JSON.parse(sessionStorage.getItem(COUNTED) ?? '[]'), [name, params]]));
    return event(name, params, ...rest);
  };
}

/** Have the account's document heard as changed once the backend has answered the page's own request, which writes it first. */
function hearFinished(changed) {
  const { request } = omega;
  omega.request = async (url, ...rest) => {
    const answer = await request.call(omega, url, ...rest);
    if (url === '/omega/user/activity') changed();
    return answer;
  };
}

async function boot() {
  const { pagePath } = document.documentElement.dataset;
  const context = { omega, options: { paths: { pagePath } } };

  // The case changes the document in Node, then calls this
  window.__accountChanged = answerAccount(readAccount);
  hearFinished(window.__accountChanged);
  count();
  await omega.initialize(window.OMEGA_BUILD_JSON.config);
  // An ask about notifications needs the worker, which the boot never waits for: here it is always there first
  if (omega.config.serviceWorker.enabled) await omega.serviceWorker.register();
  await guard(context);
  if (omega.isDevelopment()) devPalette();

  await PAGES[pagePath]?.(context);
}

window.__omega = omega;
boot();
