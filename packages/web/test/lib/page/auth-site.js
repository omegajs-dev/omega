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
import app from '../../../core/js/pages/app/index.js';
import notFound from '../../../core/js/pages/404/index.js';
import checkout from '../../../core/js/pages/payment/checkout/index.js';
import confirmation from '../../../core/js/pages/payment/confirmation/index.js';
import { standIn } from '../../../dist/vendor/devkit/test/push-question.js';
import { answerAccount, hearCaptures, wholeOf } from './recorders.js';

const PAGES = {
  '/signin': signin,
  '/signup': signup,
  '/reset': reset,
  '/token': token,
  '/agree': agree,
  '/app': app,
  '/404': notFound,
  '/payment/checkout': checkout,
  '/payment/confirmation': confirmation,
};

/** Have the tab keep one more value under this key, from one page to the next. */
function keep(key, value) {
  sessionStorage.setItem(key, JSON.stringify([...JSON.parse(sessionStorage.getItem(key) ?? '[]'), value]));
}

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
    keep('case:counted', [name, params]);
    return event(name, params, ...rest);
  };
}

/** Keep the page each question about notifications comes up on, which the person closes, and the page each push subscription is fetched on. */
function keepPushes() {
  standIn({ onAsked: () => keep('case:asked', window.location.pathname) });

  const { subscribe } = PushManager.prototype;
  PushManager.prototype.subscribe = function subscribeAndKeep(...args) {
    keep('case:subscribed', window.location.pathname);
    return subscribe.apply(this, args);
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
  keepPushes();
  hearCaptures((error) => keep('case:captured', wholeOf(error)));
  await omega.initialize(window.OMEGA_BUILD_JSON.config);
  await guard(context);
  if (omega.isDevelopment()) devPalette();

  await PAGES[pagePath]?.(context);
}

window.__omega = omega;
boot();
