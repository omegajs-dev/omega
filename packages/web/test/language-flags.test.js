/**
 * The language-flag aliases (#129) — the client switcher fetches a flag by the
 * row's own hreflang code, so the build writes language-named copies of the
 * country-named core set into the emitted icon dir. Runs the REAL emitIcons
 * over the REAL core/icons set (no fixture flags: the point is that the shipped
 * set reaches the shipped path).
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/web/test');
const { emitIcons } = require('../dist/vendor/devkit/icons.js');
const { LANGUAGE_NAMES } = require('../dist/vendor/devkit/translate/index.js');

const { emitLanguageFlags, FALLBACK_FLAG } = require('../dist/language-flags.js');
const { PATHS } = require('../dist/paths.js');
const { WEB } = require('./lib/web-target.js');

const OUT = path.join(WEB, '.omega', 'language-flags-test-out');
const FALLBACK = path.join(PATHS.core, 'icons', 'flags', FALLBACK_FLAG);

/** Emit the icon set (flags included) into a clean output dir. */
function emitInto(outDir) {
  fs.rmSync(outDir, { recursive: true, force: true });
  emitIcons({ outDir, coreIconsDir: path.join(PATHS.core, 'icons') });

  return path.join(outDir, 'assets', 'icons', 'flags');
}

describe('language-flags', () => {
  test('emitIcons already ships the core flag set: the aliases only add names to it', () => {
    const flagsDir = emitInto(OUT);

    assert.ok(fs.existsSync(path.join(flagsDir, 'us.svg')), 'the country-named set is the emitted one');
    assert.ok(!fs.existsSync(path.join(flagsDir, 'lang')), 'and carries no language namespace of its own');
  });

  test('a language row can fetch its own code: lang/en → the us flag, byte for byte', () => {
    const flagsDir = emitInto(OUT);
    const { files } = emitLanguageFlags({ outDir: OUT });

    assert.ok(files > 0, 'aliases were written');
    assert.deepStrictEqual(fs.readFileSync(path.join(flagsDir, 'lang', 'en.svg')), fs.readFileSync(path.join(flagsDir, 'us.svg')), 'lang/en.svg IS the us flag: the map is template-kit\'s, not a second copy');
    assert.ok(fs.existsSync(path.join(flagsDir, 'lang', 'ja.svg')), 'ja → jp');
    assert.ok(fs.existsSync(path.join(flagsDir, 'lang', 'zh.svg')), 'zh → cn');
    assert.ok(fs.existsSync(path.join(flagsDir, 'lang', 'es.svg')), 'a language whose code equals its country is aliased too: the browser path is uniform');
  });

  test('the language namespace never touches a country flag of the same name', () => {
    const flagsDir = emitInto(OUT);
    const argentina = fs.readFileSync(path.join(flagsDir, 'ar.svg'));
    const canada = fs.readFileSync(path.join(flagsDir, 'ca.svg'));

    emitLanguageFlags({ outDir: OUT });

    // ar = Arabic AND Argentina, ca = Catalan AND Canada; the map sends both
    // languages elsewhere (ar → sa, ca → es), so a flat alias would have
    // overwritten two real flags
    assert.deepStrictEqual(fs.readFileSync(path.join(flagsDir, 'ar.svg')), argentina, 'ar.svg is still Argentina');
    assert.deepStrictEqual(fs.readFileSync(path.join(flagsDir, 'ca.svg')), canada, 'ca.svg is still Canada');
    assert.deepStrictEqual(fs.readFileSync(path.join(flagsDir, 'lang', 'ar.svg')), fs.readFileSync(path.join(flagsDir, 'sa.svg')), 'and an Arabic row gets Saudi Arabia, from its own namespace');
    assert.deepStrictEqual(fs.readFileSync(path.join(flagsDir, 'lang', 'ca.svg')), fs.readFileSync(path.join(flagsDir, 'es.svg')), 'a Catalan row gets Spain');
  });

  test('#827 fa and el alias their country flags: lang/fa → ir, lang/el → gr, byte for byte', () => {
    const flagsDir = emitInto(OUT);
    emitLanguageFlags({ outDir: OUT });

    assert.deepStrictEqual(fs.readFileSync(path.join(flagsDir, 'lang', 'fa.svg')), fs.readFileSync(path.join(flagsDir, 'ir.svg')), 'a Farsi row gets Iran');
    assert.deepStrictEqual(fs.readFileSync(path.join(flagsDir, 'lang', 'el.svg')), fs.readFileSync(path.join(flagsDir, 'gr.svg')), 'a Greek row gets Greece');
  });

  test('#827 a language whose country has no flag gets the neutral fallback glyph', () => {
    const flagsDir = emitInto(OUT);
    emitLanguageFlags({ outDir: OUT });

    assert.ok(!fs.existsSync(path.join(flagsDir, 'il.svg')), 'the set carries no Israeli flag to alias');
    assert.ok(fs.existsSync(path.join(flagsDir, 'lang', 'he.svg')), 'yet a Hebrew row still has a file to fetch');
    assert.deepStrictEqual(fs.readFileSync(path.join(flagsDir, 'lang', 'he.svg')), fs.readFileSync(FALLBACK), 'and it IS lang-fallback.svg, byte for byte');
  });

  test('#827 every supported language (LANGUAGE_NAMES plus en) has an alias after one emit', () => {
    const flagsDir = emitInto(OUT);
    emitLanguageFlags({ outDir: OUT });

    const missing = [...Object.keys(LANGUAGE_NAMES), 'en']
      .filter((code) => !fs.existsSync(path.join(flagsDir, 'lang', `${code}.svg`)));

    assert.deepStrictEqual(missing, [], 'no supported code is left for the switcher to 404 on');
  });

  test('#827 the pass is idempotent: a second run over the same output changes nothing', () => {
    const flagsDir = emitInto(OUT);
    const snapshot = () => fs.readdirSync(path.join(flagsDir, 'lang')).sort()
      .map((name) => [name, fs.readFileSync(path.join(flagsDir, 'lang', name)).toString('base64')]);
    const first = emitLanguageFlags({ outDir: OUT });
    const afterFirst = fs.readdirSync(flagsDir, { recursive: true }).sort();
    const aliasesAfterFirst = snapshot();
    const second = emitLanguageFlags({ outDir: OUT });

    assert.strictEqual(second.files, first.files, 'the same alias count');
    assert.deepStrictEqual(fs.readdirSync(flagsDir, { recursive: true }).sort(), afterFirst, 'the same files');
    assert.deepStrictEqual(snapshot(), aliasesAfterFirst, 'the same bytes in every alias');
  });

  test('an output with no emitted icon set is a no-op, not a crash', () => {
    const empty = path.join(WEB, '.omega', 'language-flags-test-empty');
    fs.rmSync(empty, { recursive: true, force: true });

    assert.deepStrictEqual(emitLanguageFlags({ outDir: empty }).files, 0, 'nothing to alias');
  });
});
