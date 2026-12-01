import fs from 'node:fs';

export default () => ({
  async setup() {
    fs.appendFileSync(process.env.FIXTURE_OUT, 'setup\n');
  },
});
