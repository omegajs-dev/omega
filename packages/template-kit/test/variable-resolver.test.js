/**
 * variable-resolver.test.js — argument parsing + variable resolution, direct.
 *
 * register-liquid.test.js proves the resolver reaches real tag markup; this
 * suite pins the rules the omega_* tags are written against: typed literals
 * evaluate before any scope lookup, in BOTH lanes (max_width=640 is the number
 * 640, not a missing path or its own text), preferLiteral keeps bare words as
 * text unless the context has them, quote-aware splitting survives commas
 * inside strings, and an unresolvable path yields null so a typo never renders
 * its own name.
 */

const { describe, test, expect } = require('@omega.js/devkit/test');
const resolver = require('../src/variable-resolver.js');

// A render context stand-in — the seam register-liquid.js builds from LiquidJS.
const CONTEXT = {
  'page.title': 'My Page',
  'post.image': '/assets/hero.png',
  'site.baseurl': '',
  hero: 'from-context',
  falsy: false,
  zero: 0,
};

const lookup = (path) => CONTEXT[path];

describe('variable-resolver', () => {
  test('quoted input is a string literal, quotes stripped', () => {
    expect(resolver.resolveInput(lookup, '"hello"')).toBe('hello');
    expect(resolver.resolveInput(lookup, "'hello'")).toBe('hello');
    // A quoted path is NOT looked up.
    expect(resolver.resolveInput(lookup, '"page.title"')).toBe('page.title');
  });

  test('unquoted input resolves through the context by default', () => {
    expect(resolver.resolveInput(lookup, 'page.title')).toBe('My Page');
    expect(resolver.resolveInput(lookup, 'hero')).toBe('from-context');
    // Unresolvable → null, never the raw text.
    expect(resolver.resolveInput(lookup, 'page.missing')).toBe(null);
  });

  test('empty and absent input resolve to null', () => {
    expect(resolver.resolveInput(lookup, '')).toBe(null);
    expect(resolver.resolveInput(lookup, null)).toBe(null);
    expect(resolver.resolveInput(lookup, undefined)).toBe(null);
  });

  test('preferLiteral resolves typed literals typed', () => {
    expect(resolver.resolveInput(lookup, '640', true)).toBe(640);
    expect(resolver.resolveInput(lookup, '-12', true)).toBe(-12);
    expect(resolver.resolveInput(lookup, '1.5', true)).toBe(1.5);
    expect(resolver.resolveInput(lookup, 'true', true)).toBe(true);
    expect(resolver.resolveInput(lookup, 'false', true)).toBe(false);
    expect(resolver.resolveInput(lookup, 'nil', true)).toBe(null);
    // A quoted number stays a string — the quotes are the author's opt-out.
    expect(resolver.resolveInput(lookup, '"640"', true)).toBe('640');
  });

  test('preferLiteral keeps bare words as text unless the context has them', () => {
    // A bare word absent from context stays literal — class=hero works.
    expect(resolver.resolveInput(lookup, 'lazy', true)).toBe('lazy');
    // A bare word PRESENT in context resolves (Ruby's truthiness guard).
    expect(resolver.resolveInput(lookup, 'hero', true)).toBe('from-context');
    // A falsy context value fails the guard, so the word stays literal.
    expect(resolver.resolveInput(lookup, 'falsy', true)).toBe('falsy');
    // A dotted path always resolves, present or not.
    expect(resolver.resolveInput(lookup, 'page.title', true)).toBe('My Page');
    expect(resolver.resolveInput(lookup, 'page.missing', true)).toBe(null);
  });

  test('bare literals evaluate before any scope lookup', () => {
    expect(resolver.resolveVariable(lookup, '640')).toBe(640);
    expect(resolver.resolveVariable(lookup, '-12')).toBe(-12);
    expect(resolver.resolveVariable(lookup, '1.5')).toBe(1.5);
    expect(resolver.resolveVariable(lookup, 'true')).toBe(true);
    expect(resolver.resolveVariable(lookup, 'false')).toBe(false);
    expect(resolver.resolveVariable(lookup, 'nil')).toBe(null);
    expect(resolver.resolveVariable(lookup, 'null')).toBe(null);
    // Surrounding whitespace does not defeat literal detection.
    expect(resolver.resolveVariable(lookup, '  640  ')).toBe(640);
  });

  test('resolveVariable maps an absent lookup to null and keeps real falsy values', () => {
    expect(resolver.resolveVariable(lookup, '')).toBe(null);
    expect(resolver.resolveVariable(lookup, 'page.missing')).toBe(null);
    // A context value of false/0 is a VALUE, not an absence.
    expect(resolver.resolveVariable(lookup, 'falsy')).toBe(false);
    expect(resolver.resolveVariable(lookup, 'zero')).toBe(0);
  });

  test('parseArguments splits on commas, trims, and preserves quoted commas', () => {
    expect(resolver.parseArguments('a, b, c')).toStrictEqual(['a', 'b', 'c']);
    expect(resolver.parseArguments('  a  ,b  ')).toStrictEqual(['a', 'b']);
    expect(resolver.parseArguments('"one, two", three')).toStrictEqual(['"one, two"', 'three']);
    expect(resolver.parseArguments("post.image, class='a, b', lazy")).toStrictEqual(['post.image', "class='a, b'", 'lazy']);
    expect(resolver.parseArguments('')).toStrictEqual([]);
    expect(resolver.parseArguments(undefined)).toStrictEqual([]);
  });

  test('parseOptions reads key=value pairs and ignores positional arguments', () => {
    const options = resolver.parseOptions(['post.image', 'width=640', "class='hero big'"]);

    expect(options).toStrictEqual({ width: '640', class: 'hero big' });
  });

  test('parseOptions without a lookup strips quotes and keeps values as text', () => {
    expect(resolver.parseOptions(['width=640', 'alt="A photo"', 'src=page.title'])).toStrictEqual({ width: '640', alt: 'A photo', src: 'page.title' });
  });

  test('parseOptions with a lookup applies the preferLiteral rule per value', () => {
    const options = resolver.parseOptions([
      'width=640',
      'webp=false',
      'class=card',
      'hero=hero',
      'src=post.image',
      'alt=page.missing',
      'title="literal text"',
    ], lookup);

    expect(options).toStrictEqual({
      // A typed literal resolves TYPED in this lane too — max_width=640 is the
      // number 640, webp=false the boolean, exactly as the non-preferLiteral
      // lane pinned above.
      width: 640,
      webp: false,
      // A bare word absent from context keeps its text — class=card works.
      class: 'card',
      // A bare word PRESENT in context resolves instead.
      hero: 'from-context',
      src: '/assets/hero.png',
      // A typo'd dotted path yields null, never its own name in the page.
      alt: null,
      title: 'literal text',
    });
  });

  test('parseOptions keeps only the FIRST = as the separator', () => {
    expect(resolver.parseOptions(['style=color:red;width=10'])).toStrictEqual({ style: 'color:red;width=10' });
  });

  test('isQuoted and stripQuotes read the raw argument shape', () => {
    expect(resolver.isQuoted('"hi"')).toBe(true);
    expect(resolver.isQuoted("'hi'")).toBe(true);
    expect(resolver.isQuoted('hi')).toBe(false);
    expect(resolver.isQuoted('')).toBe(false);
    expect(resolver.isQuoted(undefined)).toBe(false);

    expect(resolver.stripQuotes('"hi"')).toBe('hi');
    expect(resolver.stripQuotes("'hi'")).toBe('hi');
    expect(resolver.stripQuotes('hi')).toBe('hi');
  });
});
