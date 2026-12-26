/**
 * The one home of what a person reads for a way to sign in, by the id Firebase gives it: the
 * name its button carries, from the brand's own config (`auth.providers`), so every message
 * says what the button says.
 */

// Libraries
import omega from '@omega.js/web/runtime';

// The ways into an account that no config names: an account can hold one all the same
const OTHERS = {
  password: 'Password',
  phone: 'Phone',
  'apple.com': 'Apple',
  'microsoft.com': 'Microsoft',
};

/**
 * @param {string} id - Firebase's id (`google.com`)
 * @returns {string} The name, or the id itself when nothing names it
 */
export function providerName(id) {
  const providers = Object.values(omega.config.auth?.providers || {});

  return providers.find((provider) => provider.id === id)?.name || OTHERS[id] || id;
}
