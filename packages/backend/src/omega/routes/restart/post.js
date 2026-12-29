import jetpack from 'fs-jetpack';
import { exec } from 'child_process';
import { requireAdmin } from '../../helpers/guards.js';

export default async ({ ctx, user, analytics }) => {

  // Send analytics event
  analytics.event('restart', {});

  requireAdmin(user);

  // Log
  ctx.log('Restarting...');

  // Remove node_modules
  jetpack.remove('node_modules');

  // Perform delayed refresh to allow a successful response
  setTimeout(function () {
    exec('refresh', (error, stdout, stderr) => {
      // Quit the process if there is an error
      if (error || stderr) {
        console.log(`error: ${error ? error.message : stderr}`);
        return process.exit(1);
      }
    });
  }, 1000);

  // Return success
  return ctx.respond({success: true});
};
