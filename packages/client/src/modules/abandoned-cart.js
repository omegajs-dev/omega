/**
 * The ONE home of the abandoned-cart contract: the reminder schedule, the
 * collection a cart lives in, and its statuses. Every @omega.js/backend and
 * @omega.js/web file that reads or writes a cart imports them from here.
 */

// Delays in seconds between reminders: 15m, 3h, 24h, 48h, 72h
export const REMINDER_DELAYS = [900, 10800, 86400, 172800, 259200];

export const COLLECTION = 'payments-carts';

// A cart's status. COMPLETED: closed by a purchase, a paying subscriber, a missing user, a
// product no config holds or reminders that are off, so the browser may open a new run on it.
// EXHAUSTED: every reminder was sent, and no browser write restarts it
// (templates/firestore.framework.rules).
export const STATUS = { PENDING: 'pending', COMPLETED: 'completed', EXHAUSTED: 'exhausted' };
