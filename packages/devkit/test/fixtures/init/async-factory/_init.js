export default async ({ record }) => ({
  setup() {
    record.push('setup');
  },
});
