/**
 * chat: the brand's chat widget on a page. Its package loads beside the page and can be here
 * later than the person, so it hears who is signed in from the one account listener.
 */

import { createLogger } from './logger.js';

const logger = createLogger('chatsy');

/**
 * Load the widget, and tell it who is signed in now and whoever follows.
 * @param {object} omega - the Omega instance; it keeps the widget as `_chatsy`
 * @param {object} config - the brand's `inbound.chat.providers.chatsy`, its `agentId` and `settings`
 * @returns {Promise<void>} never rejects: a page goes on without its chat
 */
export async function startChat(omega, config) {
  try {
    const { default: Chatsy } = await import('chatsy');

    omega._chatsy = new Chatsy(config.agentId, omega._chatsyOptions(config));

    omega.auth.listen(({ user }, last) => {
      // The same person, with a new plan say, is nothing new to a chat
      if (last?.user.uid === user.uid) {
        return;
      }

      const { uid, email, profile } = user;

      omega._chatsy.setUser(uid ? { id: uid, email, firstName: profile.displayName, photoURL: profile.photoURL } : null);
    });

    logger.log('Initialized');
  } catch (error) {
    logger.error('Failed to initialize:', error);
  }
}
