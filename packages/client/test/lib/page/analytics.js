/** What the analytics suite runs inside its page: the recorders standing where Google's tag and desktop's preload are. */
import { callsOf } from './watch.js';

export { callsOf };

/** The page's `gtag`, each command kept. */
export function gtagCalls() {
  const calls = [];
  window.gtag = (...args) => calls.push(args);
  return calls;
}

/** The preload's surface, fire-and-forget IPC into the main process: what crossed it, in order. */
export function bridge() {
  const crossed = { events: [], properties: [] };
  return {
    crossed,
    event: (name, params) => crossed.events.push({ name, params }),
    setUserProperties: (properties) => crossed.properties.push(properties),
  };
}

/** What an IPC bridge does when handed something structured clone cannot carry: it throws where the caller stands. */
export const unclonable = {
  event: () => { throw new Error('An object could not be cloned.'); },
  setUserProperties: () => { throw new Error('An object could not be cloned.'); },
};

// Where the stand-in below keeps its entries, which a reload of the page leaves in place.
const EXTENSION_STORE = 'extension-store';

/** What `chrome.storage.local` holds. */
export const extensionStore = () => JSON.parse(localStorage.getItem(EXTENSION_STORE) ?? '{}');

/** The storage an extension's page has and no web page is given: it outlives the page. */
export function giveExtensionStorage() {
  window.chrome = {
    ...window.chrome,
    storage: {
      local: {
        get: async (key) => {
          const store = extensionStore();
          return key in store ? { [key]: store[key] } : {};
        },
        set: async (entries) => localStorage.setItem(EXTENSION_STORE, JSON.stringify({ ...extensionStore(), ...entries })),
      },
    },
  };
}
