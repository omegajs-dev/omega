/**
 * What the Sentry suite runs inside its page. Its errors are made here, in the
 * bundle, since the reporter sends only what carries a frame of a bundle of ours.
 */
import { until, turn } from './watch.js';

export { until, turn };

/** Report like a visitor's browser: the reporter drops what an automated one raises. */
export function asVisitor() {
  Object.defineProperty(navigator, 'webdriver', { value: false, configurable: true });
}

/** Keep what a case throws on purpose off the browser's own report, once every listener has it. */
export function expectErrors() {
  for (const type of ['error', 'unhandledrejection']) window.addEventListener(type, (event) => event.preventDefault());
}

/** An error of our bundle's, for the case to capture. */
export const failure = (message) => new Error(message);

/** Throw <message> where nothing catches it, and wait until the page has heard it. */
export async function throwUncaught(message) {
  const heard = new Promise((resolve) => { window.addEventListener('error', resolve, { once: true }); });
  setTimeout(() => { throw failure(message); }, 0);
  await heard;
}

/** Reject with <message> where nothing catches it, and wait until the page has heard it. */
export async function rejectUncaught(message) {
  const heard = new Promise((resolve) => { window.addEventListener('unhandledrejection', resolve, { once: true }); });
  Promise.reject(failure(message));
  await heard;
}

/** Whether the visit is being recorded, and whether the tab still holds the mark Sentry knows a recorded one by. */
export const recording = (omega) => ({
  runs: omega.sentry.Sentry.getReplay()?.getRecordingMode() !== undefined,
  marked: sessionStorage.getItem('sentryReplaySession') !== null,
});

/** The page's early-error buffer: its length, null when there is none. */
export const buffered = () => window.__OMEGA_EARLY_ERRORS?.length ?? null;

/** Wait past the page's idle moment, where a start that was scheduled has happened. */
export async function idle() {
  await new Promise((resolve) => { requestIdleCallback(resolve, { timeout: 3000 }); });
  await turn();
}
