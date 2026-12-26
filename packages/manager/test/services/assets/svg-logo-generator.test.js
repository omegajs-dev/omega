/**
 * SVG logo generator tests. The service renders its own path data instead
 * of calling opentype.js's `Path.prototype.toPathData`, whose rounding
 * helper turns a coordinate sitting within float noise of an integer into
 * NaN and poisons the whole wordmark. One case pins the exact command that
 * breaks upstream (the synthetic font in pipeline.test.js has integer
 * coordinates, so it can never hit it), the refusal proves a non-finite path is
 * never written, and the integration case renders a real font that holds such a
 * command when it is installed. The starter mark is judged as a picture.
 */
const { describe, test, mkTmp } = require('@omega.js/devkit/test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const opentype = require('opentype.js');
const sharp = require('sharp');

const { renderPathData, generateWordmark, generateStarterMark } = require('../../../src/services/assets/lib/svg-logo-generator.js');
const { loadFont, STARTER_FONT } = require('../../../src/services/assets/lib/font-loader.js');
const { convertSvgToBlack } = require('../../../src/services/assets/lib/svg-to-black.js');

// The glyph that found the bug: SourceSansPro-Semibold's `N` at 72px
const SEMIBOLD_N_SEGMENT = [
  { type: 'M', x: 0, y: 0 },
  { type: 'L', x: 18.000000000000004, y: -26.496000000000002 },
  { type: 'Z' },
];

const SEMIBOLD_PATH = '/Library/Fonts/SourceSansPro-Semibold.otf';

// ─── The real font ───────────────────────────────────────────────────────────

const semiboldMissing = fs.existsSync(SEMIBOLD_PATH) ? null : `${SEMIBOLD_PATH} is not installed`;
// `skip` must be ABSENT to run: node's runner reports `skip: null` as SKIP
const semiboldOptions = semiboldMissing ? { skip: semiboldMissing } : {};

// ─── The starter mark ────────────────────────────────────────────────────────

// A font whose every letter is a plain box of its own width, so what is cut out of a mark names the letter
const BOX_HEIGHT = 700;
const BOX_WIDTHS = { 4: 300, B: 100, H: 500, T: 800 };

/** That font. Each box starts well right of the pen, so only its outline says where its middle is. */
function boxFont() {
  const boxes = Object.entries(BOX_WIDTHS).map(([letter, width]) => {
    const box = new opentype.Path();
    box.moveTo(200, 0);
    box.lineTo(200, BOX_HEIGHT);
    box.lineTo(200 + width, BOX_HEIGHT);
    box.lineTo(200 + width, 0);
    box.close();
    return new opentype.Glyph({ name: `box${letter}`, unicode: letter.codePointAt(0), advanceWidth: width + 250, path: box });
  });
  const notdef = new opentype.Glyph({ name: '.notdef', unicode: 0, advanceWidth: 650, path: new opentype.Path() });

  return new opentype.Font({ familyName: 'Boxes', styleName: 'Regular', unitsPerEm: 1000, ascender: 800, descender: -200, glyphs: [notdef, ...boxes] });
}

// How large a mark is drawn, in pixels, and how far off a drawn edge may be
const SIDE = 1000;
const EDGE = 4;

/** The clear part around the middle of a drawn mark: the pixels it starts and ends at, across and down. */
async function cutOut(svg) {
  const alpha = await sharp(Buffer.from(svg)).resize(SIDE, SIDE).ensureAlpha().extractChannel('alpha').raw().toBuffer();
  const clearFrom = (place) => {
    const isClear = (step) => step >= 0 && step < SIDE && alpha[place(step)] < 128;
    let [start, end] = [SIDE / 2, SIDE / 2];
    while (isClear(start - 1)) start -= 1;
    while (isClear(end)) end += 1;
    return [start, end];
  };

  return { across: clearFrom((x) => (SIDE / 2) * SIDE + x), down: clearFrom((y) => y * SIDE + SIDE / 2) };
}

describe('svg-logo-generator', () => {
  // ─── Rendering ───────────────────────────────────────────────────────────────
  test('svg-logo-generator: float-noise coordinates render clean (opentype yields NaN)', () => {
    // Red: upstream's own renderer poisons this path
    const path = new opentype.Path();
    path.extend(SEMIBOLD_N_SEGMENT);
    assert.match(path.toPathData(4), /NaN/);

    // Green: ours rounds correctly
    assert.strictEqual(renderPathData(SEMIBOLD_N_SEGMENT), 'M0 0L18-26.496Z');
  });

  test('svg-logo-generator: every command type packs like SVG path data', () => {
    const rendered = renderPathData([
      { type: 'M', x: 1.5, y: -2 },
      { type: 'L', x: 3, y: 4.00001 },
      { type: 'C', x1: 1, y1: -1, x2: 2, y2: -2, x: 3, y: -3 },
      { type: 'Q', x1: 0.12345, y1: 5, x: 6, y: 7 },
      { type: 'Z' },
    ]);

    assert.strictEqual(rendered, 'M1.5-2L3 4C1-1 2-2 3-3Q0.1235 5 6 7Z');
  });

  // ─── The refusal ─────────────────────────────────────────────────────────────
  test('svg-logo-generator: a non-finite coordinate is refused, naming the font and the text', () => {
    const font = {
      getPath: () => ({
        commands: [{ type: 'M', x: 0, y: 0 }, { type: 'L', x: NaN, y: 12 }],
        getBoundingBox: () => ({ x1: 0, y1: 0, x2: 40, y2: 20 }),
      }),
    };

    assert.throws(() => generateWordmark('Notifly', font, '/Library/Fonts/Broken-Font.otf'), (error) => /Broken-Font\.otf/.test(error.message) && /Notifly/.test(error.message));
  });

  test('svg-logo-generator: a real font\'s wordmark holding such a command renders clean', semiboldOptions, () => {
    const loaded = loadFont('SourceSansPro-Semibold', mkTmp('omega-svg-logo-'));
    assert.ok(loaded, 'the installed font resolves');

    const svg = generateWordmark('Notifly', loaded.font, loaded.fontPath);

    assert.doesNotMatch(svg, /NaN|Infinity/);
    const pathData = svg.match(/<path d="([^"]+)"/)[1];
    assert.ok(pathData.length > 200, `wordmark path is substantial (got ${pathData.length} chars)`);
  });

  // ─── The starter mark ────────────────────────────────────────────────────────
  test('starter mark: a letter of omega\'s own font is clear in the drawn mark and in its all-black version, and the square around it is not', async () => {
    const { font, fontPath } = loadFont(STARTER_FONT, mkTmp('omega-svg-logo-'));
    const mark = generateStarterMark({ id: 'fixture-brand', name: 'Ink', color: '#e63946' }, font, fontPath);

    for (const [version, svg] of Object.entries({ mark, black: convertSvgToBlack(mark) })) {
      const { across: [left, right], down: [top, bottom] } = await cutOut(svg);

      assert.ok(right - left > EDGE && bottom - top > right - left, `${version}: an I is cut out, ${right - left} by ${bottom - top}`);
      for (const [side, room] of Object.entries({ left, right: SIDE - right, top, bottom: SIDE - bottom })) {
        assert.ok(room > SIDE / 20, `${version}: the square is painted ${side} of the letter, ${room} wide`);
      }
    }
  });

  for (const [name, id, letter] of [
    ['42 Things', 'things', '4'],
    ['#home', 'fixture-brand', 'H'],
    ['東京 tea', 'fixture-brand', 'T'],
    ['東京', 'better-tea', 'B'],
  ]) {
    test(`starter mark: a brand named "${name}" gets the letter ${letter}, in the middle of the square`, async () => {
      const { across: [left, right], down: [top, bottom] } = await cutOut(generateStarterMark({ id, name, color: '#e63946' }, boxFont(), 'Boxes.otf'));

      const width = (bottom - top) * (BOX_WIDTHS[letter] / BOX_HEIGHT);
      assert.ok(Math.abs(right - left - width) <= EDGE, `the letter is ${right - left} wide, and ${letter} is ${width.toFixed()} at its height of ${bottom - top}`);
      assert.ok(Math.abs(left - (SIDE - right)) <= EDGE, `${left} left of it, ${SIDE - right} right`);
      assert.ok(Math.abs(top - (SIDE - bottom)) <= EDGE, `${top} above it, ${SIDE - bottom} below`);
    });
  }
});
