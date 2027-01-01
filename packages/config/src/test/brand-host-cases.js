/**
 * The one case table for `resolvedBrandHost(config)`, read by config's suite
 * and the web dev palette's, so both surfaces answer from the same rows. It sits
 * in `src/` so a framework's shipped suite reaches it vendored, under `dist/vendor/config/test/`.
 * `host: ''` means no brand host is known: the palette falls back to the page.
 */
module.exports = [
  {
    name: 'brand.url answers first, over the instance url',
    config: { url: 'https://admin.omegajs.dev', brand: { url: 'https://playground.omegajs.dev' } },
    host: 'playground.omegajs.dev',
  },
  {
    name: 'the top-level url is the fallback when no brand.url is set',
    config: { url: 'https://second.omegajs.dev' },
    host: 'second.omegajs.dev',
  },
  {
    name: 'a scheme-less brand.url still resolves, lowercased',
    config: { brand: { url: 'Switchboard.StreamForge.app' } },
    host: 'switchboard.streamforge.app',
  },
  {
    name: 'a slash at the end is no part of the host',
    config: { brand: { url: 'https://example.com/' } },
    host: 'example.com',
  },
  {
    name: 'a path is no part of the host',
    config: { brand: { url: 'https://example.com/shop' } },
    host: 'example.com',
  },
  {
    name: 'a port is no part of the host',
    config: { brand: { url: 'https://example.com:8080' } },
    host: 'example.com',
  },
  {
    name: 'capitals become small letters',
    config: { brand: { url: 'https://EXAMPLE.com' } },
    host: 'example.com',
  },
  {
    name: 'a www. label stays',
    config: { brand: { url: 'https://www.example.com' } },
    host: 'www.example.com',
  },
  {
    name: 'an unparseable brand.url gives the empty host',
    config: { brand: { url: 'https://exa mple.com' } },
    host: '',
  },
  {
    name: 'no url at all gives the empty host',
    config: {},
    host: '',
  },
];
