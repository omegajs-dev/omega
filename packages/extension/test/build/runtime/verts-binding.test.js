// Build-layer pin for the verts auto-bind: the page contexts (ONE class in
// page-context.js) wire lib/verts.js after the client boots, the binder pins the
// house lane (extension surfaces never run AdSense: store policy + MV3 CSP), the
// client subset carries advertising/company through, and content/background/
// offscreen do NOT bind. Surface files are browser-context ES modules, so this
// pins the SOURCE text, like cache-warming.test.js; the binder's runtime
// behavior is pinned in @omega.js/client's own suite (client test/verts/units.test.js).

const fs = require('fs');
const path = require('path');
const assert = require('node:assert/strict');
const { describe, test, steps } = require('@omega.js/extension/test');

const ROOT = path.join(__dirname, '..', '..', '..', 'dist');
const read = (...segments) => fs.readFileSync(path.join(ROOT, ...segments), 'utf8');

const SURFACES = ['popup.js', 'options.js', 'sidepanel.js', 'page.js'];
const PAGE_CONTEXT = read('page-context.js');
const NON_SURFACES = ['content.js', 'background.js', 'offscreen.js'];
const VERTS_LIB = read('lib', 'verts.js');
// What the baked snapshot carries is @omega.js/config's cut, the one all three
// browser bakes are written from.
const { clientConfig } = require('../../../dist/vendor/config/index.js');

describe('verts auto-bind: surface wiring + house-lane pin + build-JSON plumbing', () => {
  const step = steps();

  test('every page surface is the page class, which calls wireAds(this) after the client boots', step(() => {
    for (const surface of SURFACES) {
      assert.match(read(surface), /import \{ Omega \} from '\.\/page-context\.js';/);
    }
    assert.match(PAGE_CONTEXT, /import \{ wireAds \} from '\.\/lib\/verts\.js';/);
    // The call sits inside initialize(), after the client boot
    assert.strictEqual(/await super\.initialize\(window\.OMEGA_BUILD_JSON\?\.config\);[\s\S]*wireAds\(this\);/.test(PAGE_CONTEXT), true);
  }));

  test('content/background/offscreen do NOT auto-bind (host-DOM / no-DOM contexts)', step(() => {
    for (const context of NON_SURFACES) {
      assert.strictEqual(read(context).includes('wireAds'), false);
      assert.strictEqual(read(context).includes('page-context.js'), false);
    }
  }));

  test('the binder pins the house lane: mount() type override, no AdSense path', step(() => {
    assert.match(VERTS_LIB, /omega\.verts\.mount\(\$el, \{ type: 'house' \}\);/);
    // The instance arrives as the argument: no singleton import
    assert.strictEqual(VERTS_LIB.includes("from '@omega.js/client'"), false);
    // The wiring marks bound hosts for observability (tests + debugging)
    assert.match(VERTS_LIB, /data-omega-vert-bound/);
    // Live binding: new [data-omega-vert] elements mount on arrival
    assert.match(VERTS_LIB, /new MutationObserver\(/);
  }));

  test('an extension page is given what the house lane reads of its config', step(() => {
    // The inhouse source 'company' finds the parent's API by its url, and by its project id
    // on a default Pages host. The bake test (build/bundle/build-json-bake) proves the
    // artifact is written from this same cut.
    const house = {
      advertising: { providers: { inhouse: { source: 'company' } }, tags: ['music'], fallback: 'inhouse' },
      company: { url: 'https://parent.example.com', cloud: { config: { projectId: 'parent-prod' } } },
    };
    const { advertising, company } = clientConfig(house);

    assert.deepStrictEqual({ advertising, company }, house);
  }));
});
