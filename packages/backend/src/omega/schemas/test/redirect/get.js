export default() => ({
  // Relative paths only: the handler refuses anything else, so the default is one too.
  url: { type: 'string', default: '/' },
});
