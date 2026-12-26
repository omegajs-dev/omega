/**
 * The page half of the confirmation suite: the real page module over the real
 * client, what it painted and when it celebrated recorded in the order they
 * happened, for a shopper whose account the case changes.
 */
import omega from '@omega.js/web/runtime';
import startPage from '../../../core/js/pages/payment/confirmation/index.js';
import { answerAccount, hearPaints } from './recorders.js';

// Each paint of the receipt, `{ paint }`, and 'celebration', in order.
const events = [];
// How many times the client started to read the account document.
let reads = 0;
// What it holds now, and what tells the client that it changed.
let stored = {};
let changed = async () => {};

// The confetti script, a CDN's own (the case's route), calls this at its first burst.
window.celebrated = () => { events.push('celebration'); };

/**
 * Boot the client for a shopper.
 * @param {object} config - the client's
 * @param {object} account - their stored account as the page opens
 * @returns {Promise<void>}
 */
export async function boot(config, account) {
  stored = account;
  changed = answerAccount(async () => stored);
  const follow = omega.auth._followAccount;
  omega.auth._followAccount = (...args) => {
    reads += 1;
    return follow(...args);
  };
  await omega.initialize(config);

  hearPaints(['confirmation'], ({ confirmation }) => events.push({ paint: confirmation }));
}

/** Change the shopper's account behind the open page, as the payment webhook does. */
export async function change(account) {
  stored = account;
  await changed();
}

/** Run the page, as a page load does. */
export const start = () => startPage();

/** What has happened so far. */
export const look = () => ({ events, reads });
