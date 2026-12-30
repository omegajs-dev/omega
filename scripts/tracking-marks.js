/**
 * What counts as a tracking mark, for `tracking-marks.test.js`: an issue number,
 * a tag of the old plan board, or a trace of who asked for a thing and when.
 * And what counts as a real mail address: one at a host somebody could own.
 */
const { scriptStrings } = require('./convert-suites-ast.js');
const { commentsIn } = require('./code-comments.js');

const STYLESHEET = /\.s?css$/;

const SHAPES = [
  // This repo's issue, by its link or its `owner/repo`.
  /\bomegajs-dev\/[\w.-]+(?:#|\/(?:issues|pull)\/)\d+/g,
  // Any number, one digit too, right after an opening bracket (no function call's) or the word; the word in quotes opens a sample.
  /(?<=(?:^|[^\w\])-])[([]|\b(?:issue|friction) )#\d{1,4}(?!\w|-\w)|(?<!["'`])\bissue \d{3,4}\b/gi,
  // Two to four digits anywhere else: no color, entity, order number or page anchor. A gray (one digit repeated) is a color anywhere.
  /(?<![&"'`([]|[./][\w-]+|\D\/|\b(?:issue|friction|order|invoice) |\b(?:color|background|fill|stroke): ?)#(?!(\d)\1*(?!\w))\d{2,4}(?!\w|-\w)/gi,
  // The board is closed, so its tags are a closed list; a checkpoint's number is not. An SVG path's `C2 4` is no tag.
  /\b(?:C[234]|D(?:5|9|10|12|13|15)|N[67])\b(?![.,]?\d| -?\d)|\bcp\d{2,3}[a-z]?\b/g,
  /(?<=[([](?:[^()[\]\n]* )?)(?:round|phase|wave)[ -]\d+[a-z]?\b/gi,
  // The sections spec by its bare section number; with the page or the RFC named before it, a reader can follow it.
  /(?<!\.md |RFC \d+ )§ ?\d+/g,
  // The owner's name, unless it is a quoted sample value.
  /(?<!["'])\bIan\b(?!["'](?!s))/g,
  /\b(?:reimagined|composition|since|ruled|ratified|narrowed) \(?20\d\d-\d\d-\d\d/gi,
];

// What a comment holds beyond `SHAPES`: a date that is no value (quoted, or in a path or a name), and a past state.
const COMMENT_SHAPES = [
  /(?<!["'`/\w-])20\d\d-\d\d-\d\d(?!["'`\w-])/g,
  /\b(?:used to|no longer|before it was|moved to|any ?more|legacy parity)\b/gi,
];
const OWN_LINK = /omegajs-dev\/[\w.-]+\/(?:issues|pull)\//;

// A mail address. None is the user part of a web address, git's sign-in name, a picture's `@2x` or a package of ours.
const ADDRESS = /(?<!:\/\/[\w.%+:-]*)\b(?!git@)\w[\w.%+'-]*@(?!\dx\.|omega\.js\/)(?:[a-z\d-]+\.)+[a-z]{2,}\b/gi;
// Its host, when it is kept for samples or mails nobody: Google's robot accounts, GitHub's no-reply addresses.
const SAFE_HOST = /[@.](?:example\.(?:com|org|net)|example|test|invalid|localhost|local|gserviceaccount\.com|users\.noreply\.github\.com)$/i;

const found = (text, shapes) => shapes.flatMap((shape) => [...text.matchAll(shape)])
  .map((match) => ({ mark: match[0], index: match.index }))
  .sort((a, b) => a.index - b.index);

const lineAt = (text, index) => text.slice(0, index).split('\n').length;

/** Every mark in `text`, as `{ mark, index }`, in reading order. */
function marksIn(text) {
  return found(text, SHAPES);
}

/** Every mark a script's strings hold, as `line mark`; its comments, names and regexes are never printed. */
function marksInStrings(file, text) {
  return scriptStrings(text).flatMap(({ line, value }) => marksIn(value).map(({ mark }) => `${line} ${mark}`));
}

/** Every mark a written file holds, as `line mark`. A file with a null byte is no text; a stylesheet is read for its comments. */
function marksInFile(file, text) {
  if (text.includes('\0')) return [];
  const parts = STYLESHEET.test(file)
    ? commentsIn(file, text).map(({ start, end }) => ({ read: text.slice(start, end), at: start }))
    : [{ read: text, at: 0 }];
  return parts.flatMap(({ read, at }) => marksIn(read).map(({ mark, index }) => `${lineAt(text, at + index)} ${mark}`));
}

/** Every mark the comments of a file of ours hold, as `line mark`; somebody else's address is a fair pointer. */
function marksInComments(file, text) {
  return commentsIn(file, text).flatMap(({ start, end }) => {
    const body = text.slice(start, end).replace(/[a-z][a-z0-9+.-]*:\/\/\S*/gi, (url) => (OWN_LINK.test(url) ? url : ' '.repeat(url.length)));
    const hits = found(body, [...SHAPES, ...COMMENT_SHAPES]);
    // A date inside a longer mark is that one mark.
    const covers = (a, b) => a.index <= b.index && b.index + b.mark.length <= a.index + a.mark.length;
    return hits.filter((hit, i) => !hits.some((other, j) => j !== i && covers(other, hit) && (!covers(hit, other) || j < i)))
      .map(({ mark, index }) => `${lineAt(text, start + index)} ${mark}`);
  });
}

/** Every mail address at a host somebody could own, as `line address`. The file is read whole; one with a null byte is no text. */
function realAddressesIn(file, text) {
  if (text.includes('\0')) return [];
  return found(text, [ADDRESS])
    .filter(({ mark }) => !SAFE_HOST.test(mark))
    .map(({ mark, index }) => `${lineAt(text, index)} ${mark}`);
}

module.exports = { marksIn, marksInStrings, marksInFile, marksInComments, realAddressesIn };
