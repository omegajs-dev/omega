/**
 * The seed reset suite's `test/_init.js`: loaded in the verb's process before
 * the seed, it records each account the seed deletes by hand, and its setup
 * marks the seed's end.
 */
import fs from 'node:fs';
import path from 'node:path';

export default ({ projectRoot, omega }) => {
  const at = (name) => path.join(projectRoot, name);
  const auth = omega.firebase.admin.auth();
  const { deleteUser } = auth;
  fs.writeFileSync(at('deleted.txt'), '');
  auth.deleteUser = (uid) => {
    fs.appendFileSync(at('deleted.txt'), `${uid}\n`);
    return deleteUser.call(auth, uid);
  };

  return {
    setup: async () => fs.writeFileSync(at('seeded.txt'), ''),
  };
};
