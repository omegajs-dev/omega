/**
 * @omega.js/config/order — canonical top-level key ordering: comments travel
 * with their keys, unknown keys keep relative order after known ones, data
 * never changes, and writeConfigValues normalizes order on every writeback.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { describe, test, expect } = require('@omega.js/devkit/test');
const JSON5 = require('json5');

// The machine registry is per-machine state: this file's fixtures record into a temp home.
require('@omega.js/devkit/test/temp-home');

const { applyCanonicalOrder, CANONICAL_TOP_LEVEL_ORDER } = require('../src/order.js');
const { writeConfigValues } = require('../src/edit.js');

const SCRAMBLED = `// File header — stays at the very top.
{
  marketing: {
    campaigns: { providers: { sendgrid: { listId: "lst_1" } } },
  },

  // Brand identity block — this comment must travel with 'brand'.
  brand: {
    id: "demo",
    name: "Demo",
  },
  zebraCustom: { x: 1 }, // unknown key (trailing comment rides along)

  // Company topology note.
  company: { id: "acme-co" },
  domain: {
    providers: { namecheap: {} },
  },
}
`;

// The canonical list's ONLY legitimate members with no schema rule: top-level
// blocks a manager service owns and reads directly. Every other entry must be
// schema-known, so a key nothing reads can never sit here unnoticed (#484 —
// `testing` did, for the whole life of the list).
const MANAGER_OWNED_NON_SCHEMA_KEYS = [
  'enabled',      // target enable flag — loadConfig reads it, not a validated value
  'local',        // the local layer's own block
  'domain',       // services/domain
  'server',       // services/server
  'assets',       // services/assets
  'certificates', // services/certificates
  'migrations',   // services/migrations
];

describe('order', () => {
  test('applyCanonicalOrder: keys land in canonical order, comments travel, data identical', () => {
    const result = applyCanonicalOrder(SCRAMBLED);

    const keys = Object.keys(JSON5.parse(result));
    expect(keys).toStrictEqual(['brand', 'company', 'domain', 'marketing', 'zebraCustom']);

    // Comment blocks moved WITH their keys
    const brandComment = result.indexOf('this comment must travel');
    const brandKey = result.indexOf('brand: {');
    expect(brandComment !== -1 && brandComment < brandKey, 'brand comment sits above brand').toBeTruthy();
    expect(result.indexOf('Company topology note') < result.indexOf('company: {'), 'company comment sits above company').toBeTruthy();
    expect(result.indexOf('Company topology note') > brandComment, 'company block moved below brand block').toBeTruthy();

    // Header comment stays at the very top, trailing comment rides its key
    expect(result.startsWith('// File header')).toBeTruthy();
    expect(result).toMatch(/zebraCustom: \{ x: 1 \}, \/\/ unknown key/);

    // Data unchanged
    expect(JSON5.parse(result)).toStrictEqual(JSON5.parse(SCRAMBLED));
  });

  test('applyCanonicalOrder: already-canonical source returns byte-identical', () => {
    const canonical = applyCanonicalOrder(SCRAMBLED);
    expect(applyCanonicalOrder(canonical)).toBe(canonical);
  });

  test('applyCanonicalOrder: unknown keys keep their relative order after known keys', () => {
    const source = `{
  bbbUnknown: 1,
  aaaUnknown: 2,
  brand: { id: "x" },
}
`;
    const keys = Object.keys(JSON5.parse(applyCanonicalOrder(source)));
    expect(keys).toStrictEqual(['brand', 'bbbUnknown', 'aaaUnknown']);
  });

  test('applyCanonicalOrder: targets is LAST by policy — even unknown keys never sort past it', () => {
    const source = `{
  targets: { web: { type: 'web' } },
  theme: { id: "classy" },
  zzzUnknown: 1,
  brand: { id: "x" },
}
`;
    const keys = Object.keys(JSON5.parse(applyCanonicalOrder(source)));
    expect(keys).toStrictEqual(['brand', 'theme', 'zzzUnknown', 'targets']);
  });

  test('applyCanonicalOrder: missing trailing comma on the last entry is handled', () => {
    const source = `{
  marketing: { campaigns: {} },
  brand: { id: "x" }
}
`;
    const result = applyCanonicalOrder(source);
    const keys = Object.keys(JSON5.parse(result));
    expect(keys).toStrictEqual(['brand', 'marketing']);
  });

  test('applyCanonicalOrder: single-line root is left alone', () => {
    const source = `{ marketing: {}, brand: { id: "x" } }`;
    expect(applyCanonicalOrder(source)).toBe(source);
  });

  test('writeConfigValues normalizes key order on every writeback', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'omega-order-'));
    fs.mkdirSync(path.join(root, 'config'));
    fs.writeFileSync(path.join(root, 'config', 'omega.json5'), SCRAMBLED);

    const { changed } = writeConfigValues(root, { 'marketing.campaigns.providers.sendgrid.listId': 'lst_2' });
    expect(changed).toBe(true);

    const written = fs.readFileSync(path.join(root, 'config', 'omega.json5'), 'utf8');
    const keys = Object.keys(JSON5.parse(written));
    expect(keys).toStrictEqual(['brand', 'company', 'domain', 'marketing', 'zebraCustom']);
    expect(written).toMatch(/listId: "lst_2"/);

    fs.rmSync(root, { recursive: true, force: true });
  });

  test('canonical list sanity: no duplicates', () => {
    expect(new Set(CANONICAL_TOP_LEVEL_ORDER).size).toBe(CANONICAL_TOP_LEVEL_ORDER.length);
  });

  test('every canonical key is schema-known or a named manager-owned block (reverse drift guard)', () => {
    const { SHARED_SCHEMA, TARGET_SCHEMAS } = require('../src/schema.js');
    const topLevel = new Set([...SHARED_SCHEMA, ...Object.values(TARGET_SCHEMAS).flat()]
      .map((rule) => rule.path.split(/[.[]/)[0]));

    const orphans = CANONICAL_TOP_LEVEL_ORDER
      .filter((key) => !topLevel.has(key) && !MANAGER_OWNED_NON_SCHEMA_KEYS.includes(key));

    expect(orphans, `canonical keys with no schema rule and no named owner: ${orphans.join(', ')}`).toStrictEqual([]);
  });

  test('canonical list covers every SHARED_SCHEMA top-level key (drift guard)', () => {
    const { SHARED_SCHEMA } = require('../src/schema.js');
    const topLevel = [...new Set(SHARED_SCHEMA.map((rule) => rule.path.split(/[.[]/)[0]))];
    const missing = topLevel.filter((key) => !CANONICAL_TOP_LEVEL_ORDER.includes(key));

    expect(missing, `schema keys absent from CANONICAL_TOP_LEVEL_ORDER: ${missing.join(', ')}`).toStrictEqual([]);
  });

  test('loadConfig: a target with no omega.json5 of its own rides the brand file alone', () => {
    const { loadConfig } = require('../src/load.js');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'omega-optional-target-'));
    fs.mkdirSync(path.join(root, 'config'));
    fs.writeFileSync(path.join(root, 'config', 'omega.json5'), `{
  brand: { id: "demo", name: "Demo" },
  targets: {
    web: { type: "web", theme: { id: "classy" } },
  },
}
`);
    const targetDir = path.join(root, 'targets', 'web');
    fs.mkdirSync(targetDir, { recursive: true });

    const { config, enabled, files } = loadConfig(targetDir, 'web');
    expect(config.brand.name, 'brand layer resolves').toBe('Demo');
    expect(config.theme.id, 'brand target overlay resolves').toBe('classy');
    expect(enabled).toBe(true);
    expect(files.local, 'no local-layer file — and that is fine').toBe(null);
    expect(files.brand.endsWith('config/omega.json5')).toBeTruthy();

    // Standalone (no brand above) still requires its own file
    const lone = fs.mkdtempSync(path.join(os.tmpdir(), 'omega-lone-'));
    expect(() => loadConfig(lone, 'web')).toThrow(/No omega\.json5 found/);

    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(lone, { recursive: true, force: true });
  });
});
