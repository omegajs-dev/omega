export default () => ({
  async setup() {
    throw new Error('setup rejected boom');
  },
});
