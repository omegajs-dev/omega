/**
 * The page half of the confirmation suite: the real page module over the real
 * client, what it painted and when it celebrated recorded in the order they
 * happened, for a shopper whose account changes from one read to the next.
 */
import omega from '@omega.js/web/runtime';
import startPage from '../../../core/js/pages/payment/confirmation/index.js';
import { answerAccount, hearPaints } from './recorders.js';

// Each paint of the receipt, `{ paint }`, and 'celebration', in order.
const events = [];
// How many times the account document was read.
let reads = 0;

// The confetti script, a CDN's own (the case's route), calls this at its first burst.
window.celebrated = () => { events.push('celebration'); };

/**
 * Boot the client for a shopper whose stored account is each of `documents` in
 * turn, the last one for good.
 * @param {object} config - the client's
 * @param {object[]} documents
 * @returns {Promise<void>}
 */
export async function boot(config, documents) {
  answerAccount(async () => {
    reads += 1;
    return documents[Math.min(reads, documents.length) - 1];
  });
  await omega.initialize(config);

  hearPaints(['confirmation'], ({ confirmation }) => events.push({ paint: confirmation }));
}

/** Run the page, as a page load does. */
export const start = () => startPage();

/** What has happened so far. */
export const look = () => ({ events, reads });
