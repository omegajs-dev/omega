/**
 * The sign-in providers of a brand's Firebase project. One project serves every website of
 * the brand, and a website can say otherwise than the brand does (`targets.<name>.auth.providers`),
 * so a provider is on for the project when any website has it on.
 */
const { signInProviders } = require('@omega.js/config');
const { targetViews } = require('@omega.js/config/env-when');

/**
 * @param {object} brandConfig - The merged brand config, its `targets` in it.
 * @returns {Object<string, { enabled: boolean, id: string, name: string, logo: string }>} Each
 *   one as the first website that has it on says it. A brand with no website has its own answer.
 */
function projectSignInProviders(brandConfig) {
  const sites = targetViews(brandConfig, 'web').map(signInProviders);

  return Object.fromEntries(Object.keys(sites[0]).map((key) => {
    const answers = sites.map((providers) => providers[key]);
    return [key, answers.find(({ enabled }) => enabled) || answers[0]];
  }));
}

module.exports = { projectSignInProviders };
