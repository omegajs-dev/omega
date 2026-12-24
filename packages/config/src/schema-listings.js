/**
 * Schema rules for the extension target's `listings`: one block per store. `id` and
 * `publisher` are what a publish addresses the store with, both public by design, and
 * `url` and `state` are what the site's /extension page shows.
 */

const LISTING_RULES = [
  {
    path:        'listings.chrome.id',
    type:        'string',
    required:    false,
    description: 'The Chrome Web Store ITEM ID the publish uploads to, the 32-letter id in the listing URL. Public by design, so it lives here and not in .env; the manage walk asks for it.',
  },
  {
    path:        'listings.chrome.publisher',
    type:        'string',
    required:    false,
    answerLevel: 'company',
    description: 'The Chrome Web Store PUBLISHER ID of the account that owns the item (Publisher > Settings in the developer dashboard): the store API addresses an item under it. An identifier, not a secret, so it lives here and not in .env. A company config may set it at the same path, and a brand that declares no such target passes over it; the manage walk asks a brand that has none.',
  },
  {
    path:        'listings.chrome.url',
    type:        'string',
    required:    false,
    match:       /^https?:\/\//,
    description: "Chrome Web Store listing URL. Feeds site.targets.extension.listings.chrome, the /extension page's button and its /extension/chrome shortlink.",
  },
  {
    path:        'listings.chrome.state',
    type:        'string',
    required:    false,
    description: 'Listing state note (e.g. live, pending review). Display-safe, informational only.',
  },
  {
    path:        'listings.firefox.id',
    type:        'string',
    required:    false,
    description: "The addons.mozilla.org ADD-ON ID, which IS the manifest's browser_specific_settings.gecko.id (AMO uses it as the add-on guid). Declared here it is authoritative: the firefox package writes it into the manifest. A brand that declares none gets the derived id pinned here by the extension's local scaffold, never by a publish.",
  },
  {
    path:        'listings.firefox.url',
    type:        'string',
    required:    false,
    match:       /^https?:\/\//,
    description: 'Firefox Add-ons (AMO) listing URL. Feeds site.targets.extension.listings.firefox.',
  },
  {
    path:        'listings.firefox.state',
    type:        'string',
    required:    false,
    description: 'Listing state note (e.g. live, pending review). Display-safe, informational only.',
  },
  {
    path:        'listings.edge.id',
    type:        'string',
    required:    false,
    description: 'The Microsoft Edge Partner Center PRODUCT ID (a GUID) the publish uploads to. Public by design, so it lives here and not in .env; the manage walk asks for it.',
  },
  {
    path:        'listings.edge.url',
    type:        'string',
    required:    false,
    match:       /^https?:\/\//,
    description: 'Microsoft Edge Add-ons listing URL. Feeds site.targets.extension.listings.edge.',
  },
  {
    path:        'listings.edge.state',
    type:        'string',
    required:    false,
    description: 'Listing state note (e.g. live, pending review). Display-safe, informational only.',
  },
  {
    path:        'listings.opera.url',
    type:        'string',
    required:    false,
    match:       /^https?:\/\//,
    description: 'Opera Add-ons listing URL. Feeds site.targets.extension.listings.opera.',
  },
  {
    path:        'listings.opera.state',
    type:        'string',
    required:    false,
    description: 'Listing state note (e.g. live, pending review). Display-safe, informational only.',
  },
  {
    path:        'listings.safari.url',
    type:        'string',
    required:    false,
    match:       /^https?:\/\//,
    description: 'App Store (Safari extension) listing URL. Feeds site.targets.extension.listings.safari.',
  },
  {
    path:        'listings.safari.state',
    type:        'string',
    required:    false,
    description: 'Listing state note (e.g. live, pending review). Display-safe, informational only.',
  },
  {
    path:        'listings.brave.url',
    type:        'string',
    required:    false,
    match:       /^https?:\/\//,
    description: 'Brave listing URL (Chrome Web Store serves Brave). Feeds site.targets.extension.listings.brave.',
  },
  {
    path:        'listings.brave.state',
    type:        'string',
    required:    false,
    description: 'Listing state note (e.g. live, pending review). Display-safe, informational only.',
  },
];

module.exports = { LISTING_RULES };
