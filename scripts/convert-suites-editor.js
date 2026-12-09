/**
 * The editor `scripts/convert-suites.js` writes a conversion through: the edits
 * a file gathers, each a range and the text that replaces it, and the rendering
 * of any range with the edits inside it, its line starts shifted by `shift` spaces.
 */
const { walk } = require('./convert-suites-ast.js');

/** The edits a conversion writes and their rendering: a range's text with the edits inside it, each line start shifted by `shift` spaces. */
function editor(text, ast) {
  const edits = [];
  const quasis = [];
  walk(ast, (node) => {
    if (node.type === 'TemplateElement') quasis.push(node);
  });
  const indentAt = (pos) => text.slice(text.lastIndexOf('\n', pos - 1) + 1).match(/^ */)[0].length;
  const shiftText = (from, to, shift) => {
    let out = '';
    for (let i = from; i < to; i++) {
      out += text[i];
      if (text[i] !== '\n' || i + 1 >= to || shift === 0 || quasis.some((q) => q.start <= i && i < q.end)) continue;
      if (shift > 0 && text[i + 1] !== '\n') out += ' '.repeat(shift);
      for (let n = 0; shift < 0 && n < -shift && i + 1 < to && text[i + 1] === ' '; n++) i++;
    }
    return out;
  };
  const render = (from, to, shift) => {
    // At one start, an insertion goes before the range that starts there, and a wider range before a narrower.
    const inside = edits.filter((e) => e.start >= from && e.end <= to)
      .sort((a, b) => a.start - b.start || (a.end > a.start) - (b.end > b.start) || b.end - a.end);
    let out = '';
    let pos = from;
    for (const edit of inside) {
      if (edit.start < pos) continue;
      out += shiftText(pos, edit.start, shift) + edit.text(shift);
      pos = edit.end;
    }
    return out + shiftText(pos, to, shift);
  };
  // `fn` builds the text from `s(node)`, a node's own text rendered at the same shift.
  const edit = (node, fn) => edits.push({ start: node.start, end: node.end, text: (shift) => fn((n) => render(n.start, n.end, shift)) });
  // A statement and its line end replaced by `words`.
  const drop = (s, words) => edits.push({ start: s.start, end: text[s.end] === '\n' ? s.end + 1 : s.end, text: () => words });
  return { edits, indentAt, shiftText, render, edit, drop };
}

module.exports = { editor };
