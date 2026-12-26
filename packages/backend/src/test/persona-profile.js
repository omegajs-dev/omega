/**
 * The identity a persona wears: a name, a place, a phone, a company, a birthday,
 * and the device and IP it signed up from, derived from the persona key so it is
 * the same on every boot.
 */

const { isPlainObject } = require('@omega.js/config/merge');
const { stamp } = require('@omega.js/client/modules/stamp.js');

/**
 * Realistic identities the personas wear. Demo-safe by construction: IANA
 * documentation IPs (RFC 5737), 555-01xx phone numbers, invented companies and
 * streets. A locale bundles what must AGREE about where a persona lives (the
 * request's geolocation, the profile location, the phone's country code, the
 * browser language). `areaCode` has no trunk zero, since
 * `personal.telephone.national` is a NUMBER; `postalCode` is written the way its
 * own country writes one, as the ad platforms normalize each country's shape.
 */
const PROFILE_LOCALES = [
  { continent: 'NA', country: 'US', region: 'California', city: 'San Diego', postalCode: '92101', latitude: 32.7157, longitude: -117.1611, language: 'en-US', callingCode: 1, areaCode: '619', ipBlock: '192.0.2' },
  { continent: 'NA', country: 'US', region: 'New York', city: 'Brooklyn', postalCode: '11201', latitude: 40.6782, longitude: -73.9442, language: 'en-US', callingCode: 1, areaCode: '212', ipBlock: '192.0.2' },
  { continent: 'NA', country: 'CA', region: 'Ontario', city: 'Toronto', postalCode: 'M5H 2N2', latitude: 43.6532, longitude: -79.3832, language: 'en-CA', callingCode: 1, areaCode: '416', ipBlock: '198.51.100' },
  { continent: 'EU', country: 'GB', region: 'England', city: 'Manchester', postalCode: 'M1 1AE', latitude: 53.4808, longitude: -2.2426, language: 'en-GB', callingCode: 44, areaCode: '161', ipBlock: '198.51.100' },
  { continent: 'EU', country: 'DE', region: 'Bavaria', city: 'Munich', postalCode: '80331', latitude: 48.1351, longitude: 11.5820, language: 'de-DE', callingCode: 49, areaCode: '89', ipBlock: '198.51.100' },
  { continent: 'EU', country: 'ES', region: 'Catalonia', city: 'Barcelona', postalCode: '08001', latitude: 41.3874, longitude: 2.1686, language: 'es-ES', callingCode: 34, areaCode: '933', ipBlock: '203.0.113' },
  { continent: 'OC', country: 'AU', region: 'Victoria', city: 'Melbourne', postalCode: '3000', latitude: -37.8136, longitude: 144.9631, language: 'en-AU', callingCode: 61, areaCode: '3', ipBlock: '203.0.113' },
  { continent: 'SA', country: 'BR', region: 'Sao Paulo', city: 'Campinas', postalCode: '13010-001', latitude: -22.9099, longitude: -47.0626, language: 'pt-BR', callingCode: 55, areaCode: '19', ipBlock: '203.0.113' },
];

/**
 * The devices personas browse on: the exact vocabulary @omega.js/client reports
 * (packages/client/src/modules/utilities.js getContext: lowercase platform and
 * browser, a `desktop|tablet|mobile` device, `web` runtime), paired with the user
 * agent that would actually produce it.
 */
const PROFILE_CLIENTS = [
  { mobile: false, device: 'desktop', platform: 'mac', browser: 'chrome', vendor: 'Google Inc.', runtime: 'web', userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36' },
  { mobile: false, device: 'desktop', platform: 'mac', browser: 'safari', vendor: 'Apple Computer, Inc.', runtime: 'web', userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15' },
  { mobile: false, device: 'desktop', platform: 'windows', browser: 'edge', vendor: 'Google Inc.', runtime: 'web', userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 Edg/126.0.0.0' },
  { mobile: false, device: 'desktop', platform: 'windows', browser: 'firefox', vendor: '', runtime: 'web', userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:127.0) Gecko/20100101 Firefox/127.0' },
  { mobile: true, device: 'mobile', platform: 'ios', browser: 'safari', vendor: 'Apple Computer, Inc.', runtime: 'web', userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1' },
  { mobile: true, device: 'mobile', platform: 'android', browser: 'chrome', vendor: 'Google Inc.', runtime: 'web', userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36' },
  { mobile: false, device: 'tablet', platform: 'ios', browser: 'safari', vendor: 'Apple Computer, Inc.', runtime: 'web', userAgent: 'Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/604.1' },
  { mobile: false, device: 'desktop', platform: 'linux', browser: 'chrome', vendor: 'Google Inc.', runtime: 'web', userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36' },
];

const PROFILE_FIRST_NAMES = ['Adrian', 'Beatriz', 'Camille', 'Desmond', 'Elena', 'Felix', 'Greta', 'Hugo', 'Imani', 'Julien', 'Klara', 'Lucas', 'Mira', 'Nadia', 'Omar', 'Priya', 'Rafael', 'Sofia', 'Theo', 'Ursula', 'Viktor', 'Wren', 'Yara', 'Zane'];
const PROFILE_LAST_NAMES = ['Alvarez', 'Bennett', 'Castellanos', 'Dubois', 'Espinoza', 'Fairbanks', 'Gallagher', 'Haddad', 'Ishikawa', 'Jensen', 'Kowalski', 'Laurent', 'Moreau', 'Nakamura', 'Okafor', 'Petrov', 'Quintero', 'Rossi', 'Sandoval', 'Thorne', 'Ueda', 'Vasquez', 'Whitfield', 'Ziegler'];
const PROFILE_STREETS = ['12 Harbour Lane', '48 Linden Street', '117 Marlowe Avenue', '205 Kestrel Road', '9 Alderway Close', '341 Beacon Street', '76 Juniper Walk', '158 Copperfield Row'];
const PROFILE_COMPANIES = ['Northgate Labs', 'Harbourline Studio', 'Meridian Works', 'Copperleaf Media', 'Foxglove Analytics', 'Ridgeway Supply', 'Lanternhouse Co', 'Saltmarsh Digital'];
const PROFILE_POSITIONS = ['Product Designer', 'Operations Lead', 'Staff Engineer', 'Marketing Manager', 'Founder', 'Data Analyst', 'Content Editor', 'Support Lead'];
const PROFILE_GENDERS = ['female', 'male', 'non-binary'];

/**
 * A stable index derived from a seed string (djb2): the same persona draws the
 * same profile on every boot, so a screenshot QA took last week still matches the
 * account in front of them, and no dependency or stored fixture is needed.
 * @param {string} seed - The string to hash
 * @param {number} size - Pool size to index into
 */
function hashIndex(seed, size) {
  let hash = 5381;

  for (let i = 0; i < seed.length; i++) {
    hash = ((hash * 33) ^ seed.charCodeAt(i)) >>> 0;
  }

  return hash % size;
}

/**
 * Draw one entry from a pool for a persona, salted so the same key can draw
 * independently from several pools.
 */
function pick(pool, key, salt) {
  return pool[hashIndex(`${key}#${salt}`, pool.length)];
}

/**
 * The identity a persona would have if it had signed up like a real user: who
 * they are, where they signed up from, and on what device. These are the sections
 * `routes/user/activity` fills from the request and the user fills from the account
 * page, and which account creation alone leaves as a wall of nulls.
 *
 * @param {string} key - The persona key (its profile is derived from it)
 * @param {string} domain - The brand's domain (the page they signed up on)
 * @returns {object} The `personal` and `activity` sections of a user doc
 */
function seededProfile(key, domain) {
  const locale = pick(PROFILE_LOCALES, key, 'locale');
  const client = pick(PROFILE_CLIENTS, key, 'client');
  const birthday = new Date(Date.UTC(
    1975 + hashIndex(`${key}#year`, 25),
    hashIndex(`${key}#month`, 12),
    1 + hashIndex(`${key}#day`, 28),
  ));

  return {
    personal: {
      birthday: stamp(birthday),
      gender: pick(PROFILE_GENDERS, key, 'gender'),
      location: {
        country: locale.country,
        region: locale.region,
        city: locale.city,
        postalCode: locale.postalCode,
        street: pick(PROFILE_STREETS, key, 'street'),
      },
      name: {
        first: pick(PROFILE_FIRST_NAMES, key, 'first'),
        last: pick(PROFILE_LAST_NAMES, key, 'last'),
      },
      company: {
        name: pick(PROFILE_COMPANIES, key, 'company'),
        position: pick(PROFILE_POSITIONS, key, 'position'),
      },
      telephone: {
        countryCode: locale.callingCode,
        // The 555-01xx fictional block, behind the locale's own area code
        national: Number(`${locale.areaCode}5550${100 + hashIndex(`${key}#phone`, 100)}`),
      },
    },
    activity: {
      geolocation: {
        ip: `${locale.ipBlock}.${1 + hashIndex(`${key}#ip`, 250)}`,
        continent: locale.continent,
        country: locale.country,
        region: locale.region,
        city: locale.city,
        latitude: locale.latitude,
        longitude: locale.longitude,
      },
      client: {
        ...client,
        language: locale.language,
        url: `https://${domain}/signup`,
      },
    },
  };
}

/**
 * Fill in every key `source` carries that `target` does not, recursively, so a
 * persona that names only its own `personal.name` keeps that name and gains
 * everything around it. `target` is mutated.
 */
function fillMissing(target, source) {
  for (const [key, value] of Object.entries(source)) {
    if (isPlainObject(value)) {
      if (!target[key] || typeof target[key] !== 'object') {
        target[key] = {};
      }
      fillMissing(target[key], value);
    } else if (target[key] === undefined) {
      target[key] = value;
    }
  }

  return target;
}

module.exports = {
  PROFILE_LOCALES,
  PROFILE_CLIENTS,
  hashIndex,
  pick,
  seededProfile,
  fillMissing,
};
