/**
 * The ONE home of where a brand's website and its pages are, for an app that opens one,
 * shows one or is opened by one. A site can stand under a path
 * (`https://acme.github.io/acme-web`), so its pages do too.
 */
import { resolvedBrandPath } from '@omega.js/config/brand-host';
import { requiredPort } from './dev-ports.js';

/**
 * The website of the run an app is in, for every link out to it: `brand.url` in production,
 * the local site in development and in testing, so no such run opens the live one. Local is
 * the origin the running website published, else its port over https, because `omega dev`
 * fronts that port with the mkcert proxy. There is deliberately no default origin: a wrong
 * one fails as a silent connection refusal.
 * @param {object} context - the instance asking (its `config` and `getEnvironment()`)
 * @param {string} writer - the build step that writes the local facts on the caller's surface
 * @param {string} [environment] - an override of the running environment
 * @param {object} [options] - `env`, the env object to read
 * @returns {string} its address
 */
export function websiteUrl(context, writer, environment, options) {
  const running = environment || context.getEnvironment(options);
  const { dev, brand } = context.config || {};

  if (running === 'development' || running === 'testing') {
    return dev?.origin || `https://localhost:${requiredPort(dev?.ports, 'website', writer, options)}`;
  }

  if (!brand?.url) {
    throw new Error('brand.url not set in config/omega.json5');
  }

  return brand.url;
}

/**
 * The address of one of the website's pages.
 * @param {string} site - the website's address (websiteUrl)
 * @param {string} route - the page, `/signin`
 * @returns {URL}
 */
export function sitePage(site, route) {
  if (!site) {
    throw new Error(`no website to open ${route} on: brand.url is not set in config/omega.json5`);
  }

  return new URL(`${resolvedBrandPath({ url: site })}${route}`, site);
}

/**
 * The page of the website an address leads to, the other way round.
 * @param {string} site - the website's address
 * @param {URL} address
 * @returns {string|null} its route, `/signin`, or null for an address anywhere else
 */
export function siteRoute(site, address) {
  return address.origin === new URL(site).origin
    ? routeUnder(resolvedBrandPath({ url: site }), address.pathname)
    : null;
}

/**
 * The route of a path on the host of a site.
 * @param {string} sitePath - the path the site stands under, `/acme-web`, '' at the root of its host
 * @param {string} pathname
 * @returns {string|null} null for a path beside the site's
 */
export function routeUnder(sitePath, pathname) {
  return `${pathname}/`.startsWith(`${sitePath}/`) ? pathname.slice(sitePath.length) : null;
}
