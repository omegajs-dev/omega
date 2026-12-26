/**
 * Surface: a custom extension page (a page context), the notes dashboard
 * Doc: node_modules/@omega.js/manager/docs/extension/components.md
 *
 * The sidepanel's list (../../lib/notes-list.js) on a page of its own.
 */
import omega from '@omega.js/extension/page';
import { mountNotes } from '../../lib/notes-list.js';

omega.initialize()
  .then(() => {
    mountNotes({ omega });

    omega.logger.log('Notes page initialized!');
  });
