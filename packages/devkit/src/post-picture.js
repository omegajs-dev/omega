/**
 * The pictures of a website: where a post's is, and which ones the build makes
 * sizes of. Whether a file is there is the caller's question, through
 * `hasFile(address)`: the build asks its disk, the backend the list it has of
 * the website's files.
 */

// Where a page finds the pictures, the one folder the build makes sizes in
const PICTURES = '/assets/images/';

// In this order: the first one with a file is the picture
const SIZED_ENDINGS = ['.jpg', '.jpeg', '.png'];

// The widths of the sizes a build makes beside a picture's own, for a phone, a tablet and a laptop
const WIDTHS = [320, 640, 1024];

// The folders whose pictures stay as they are: the head links the favicon set by
// its exact names, and omega's own core pictures are small already
const WHOLE_FOLDERS = ['favicon', 'core'];

/**
 * Is this address in a folder the build makes sizes in? A commit asks it too,
 * before it makes a photo light.
 * @param {string} address - the picture's address on a page, a query or not
 * @returns {boolean} true under `/assets/images/`, but for the folders `core` and `favicon`
 */
function inSizedFolder(address) {
  const [file] = String(address).split(/[?#]/);
  const [folder] = file.slice(PICTURES.length).split('/');
  return file.startsWith(PICTURES) && !WHOLE_FOLDERS.includes(folder);
}

/**
 * Does a build make sizes of this picture (`-640px`, and each as `.webp`)? The
 * build asks it of each file, a tag of the address it writes, so a page names no
 * size that is never made.
 * @param {string} address - the picture's address on a page, a query or not
 * @returns {boolean}
 */
function hasSizes(address) {
  const [file] = String(address).split(/[?#]/);
  return inSizedFolder(file) && SIZED_ENDINGS.some((ending) => file.toLowerCase().endsWith(ending));
}

/**
 * The folder of a post's pictures, as a page addresses it. Its source lies at
 * the same path under the website's `src/`.
 * @param {string|number} id - `post.id`
 * @returns {string}
 */
function postPictureFolder(id) {
  return `${PICTURES}blog/post-${id}/`;
}

/**
 * The picture at an address that names no ending.
 * @param {string} base - the address, without its ending
 * @param {function(string): boolean} hasFile - is there a file at this address?
 * @returns {string} `base` with the first ending whose file is there, else with `.jpg`
 */
function pictureAt(base, hasFile) {
  const ending = SIZED_ENDINGS.find((candidate) => hasFile(`${base}${candidate}`)) || SIZED_ENDINGS[0];
  return `${base}${ending}`;
}

/**
 * A post's name without the date in front of it, as its address has it.
 * @param {string} name - the name of its file without the ending, a date in front or not
 * @returns {string}
 */
function undated(name) {
  return name.replace(/^\d{4}-\d{2}-\d{2}-/, '');
}

/**
 * A post's main picture: the one it names, none for `image: false`, else the
 * file of its own name in its own folder. A post with no id has its name there.
 * @param {object} post
 * @param {string|false} [post.image] - `post.image`
 * @param {string|number} [post.id] - `post.id`
 * @param {string} post.slug - the post's name, a date in front or not
 * @param {function(string): boolean} hasFile - is there a file at this address?
 * @returns {string} '' for a post with no picture
 */
function postPicture({ image, id, slug }, hasFile) {
  if (image) return image;
  if (image === false) return '';

  return pictureAt(`${postPictureFolder(id || slug)}${undated(slug)}`, hasFile);
}

module.exports = { PICTURES, SIZED_ENDINGS, WIDTHS, inSizedFolder, hasSizes, postPictureFolder, pictureAt, undated, postPicture };
