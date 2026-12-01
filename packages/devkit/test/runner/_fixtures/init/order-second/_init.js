export default ({ record }) => ({
  async setup() {
    record.push('second');
  },
});
