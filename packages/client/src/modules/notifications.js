import { createLogger } from './logger.js';
import { pushSupported } from './firebase-services.js';
import { stamp } from './stamp.js';

const logger = createLogger('push');
const syncLogger = createLogger('push:sync');

// When the browser was last asked, whoever asked
const ASKED_AT = 'pushNotifications.timestamp';

// Whether this is Chromium, which alone shows the question at any time. The others show it within
// a click, and refuse it elsewhere without a word
const showsAnytime = () => 'userAgentData' in navigator;

class Notifications {
  constructor(omega) {
    this.omega = omega;
    this._requestInProgress = false;

    // The ask() under way, or null, whether a page ordered it, and whether the browser's question
    // stands (isAsking)
    this._pendingAsk = null;
    this._isOrdered = false;
    this._isAsking = false;
  }

  initialize(config) {
    // Public by design: a VAPID public key ships to every browser
    this._vapidKey = this.omega.config?.cloud?.messaging?.vapidKey || null;

    const storage = this.omega.storage;
    const stored = storage.get('notifications');
    const permission = typeof Notification !== 'undefined' ? Notification.permission : 'default';

    logger.log('Page load check:', { storedSubscribed: stored?.subscribed, storedToken: stored?.token?.slice(-8), permission });

    // If localStorage says subscribed but browser permission disagrees, clear it
    if (stored?.subscribed && permission !== 'granted') {
      logger.log('Clearing stale subscription — permission is', permission);
      storage.set('notifications', { subscribed: false, token: null });
    }

    // Arm auto-request if not currently subscribed (including just-cleared)
    const autoRequest = config?.autoRequest;
    if ((!stored?.subscribed || permission !== 'granted') && autoRequest > 0) {
      logger.log('Arming auto-request (delay:', `${autoRequest}ms)`);
      this._setupAutoRequest(autoRequest);
    }

    // Listen for foreground messages (tab is focused)
    if (permission === 'granted') {
      logger.log('Setting up foreground listener...', { supported: this.isSupported() });
      this.onMessage((payload) => {
        logger.log('Foreground message received:', payload);
      }).then(unsub => {
        logger.log('Foreground listener registered:', typeof unsub === 'function' ? 'OK' : 'FAILED (got empty fn)');
      });
    }
  }

  _setupAutoRequest(delay) {
    if (typeof document === 'undefined') {
      return;
    }

    const handleClick = () => {
      document.removeEventListener('click', handleClick);

      setTimeout(() => this.ask({ automatic: true }), delay);
    };

    document.addEventListener('click', handleClick);
  }

  // Whether the brand asks for notifications at all (`client.pushNotifications.enabled`).
  // Every ask reads it here, a brand's own included, so no caller checks it first
  isOn() {
    return Boolean(this.omega.config.pushNotifications?.enabled);
  }

  // Check if notifications are supported: the browser's own support and a
  // configured Firebase, answered without loading the messaging SDK
  isSupported() {
    return 'Notification' in window &&
           pushSupported() &&
           !!this.omega.firebaseApp;
  }

  // Check if user is subscribed to notifications
  async isSubscribed() {
    try {
      if (!this.isSupported()) {
        return false;
      }

      return Notification.permission === 'granted';
    } catch (error) {
      console.error('Check subscription error:', error);
      return false;
    }
  }

  /**
   * Ask at a moment the browser shows it. A page's own call always asks, since the brand chose the
   * moment. Somebody who has allowed notifications is subscribed with no question. The rule:
   * docs/client/modules.md § Notifications.
   * @param {object} [options]
   * @param {boolean} [options.automatic] - omega's own questions: at most one in `timeout`
   * @returns {Promise<void>} settles once there is nothing more to do, and never rejects. Two
   *   calls at once are one question, and a page's own lifts the rest for both.
   */
  ask({ automatic = false } = {}) {
    this._isOrdered ||= !automatic;
    this._pendingAsk ??= this._askPolitely()
      .catch((error) => logger.warn('Not subscribed:', error.message));

    return this._pendingAsk;
  }

  async _askPolitely() {
    try {
      // The one wait before the gates. From here to the `finally` nothing waits once it is a no,
      // so a page's call never joins a question that was given up
      const swRegistration = await this.omega.serviceWorker.registered;
      if (!swRegistration || !this._mayAsk()) {
        return;
      }

      if (Notification.permission !== 'granted') {
        await this._untilShown();

        // The wait can be long, and another tab can have asked meanwhile
        if (!this._mayAsk()) {
          return;
        }
      }

      await this.subscribe();
    } finally {
      this._pendingAsk = null;
      this._isOrdered = false;
    }
  }

  // Whether ask() has anything to do here: a yes to save, or a question that is ordered or due
  _mayAsk() {
    if (!this.isOn() || !this.isSupported() || Notification.permission === 'denied') {
      return false;
    }

    const { config, storage } = this.omega;

    return Notification.permission === 'granted'
      || this._isOrdered
      || Date.now() - storage.get(ASKED_AT, 0) >= config.pushNotifications.config.timeout;
  }

  // Wait for a moment the browser shows a question: now, or the next click of a person that is
  // about nothing else. One on a link leaves the page, and one in a form is on its way to
  // something. What was pressed before says nothing: it can have been either
  _untilShown() {
    return new Promise((resolve) => {
      if (showsAnytime()) {
        resolve();
        return;
      }

      const handleClick = (event) => {
        if (!event.isTrusted || event.target.closest('a, form')) {
          return;
        }

        document.removeEventListener('click', handleClick);
        resolve();
      };

      document.addEventListener('click', handleClick);
    });
  }

  // Whether the browser's question stands now: it takes the pointer and the focus off the page
  isAsking() {
    return this._isAsking;
  }

  // Subscribe to push notifications: for a button that says so. It knows no rest and waits for no
  // moment. With notifications off it answers, and asks nothing
  async subscribe(options = {}) {
    if (!this.isOn()) {
      logger.log('Not asking: notifications are off for this brand');
      return { subscribed: false, token: null };
    }

    if (!this.isSupported()) {
      throw new Error('Push notifications are not supported');
    }

    if (this._requestInProgress) {
      throw new Error('Subscription request already in progress');
    }

    this._requestInProgress = true;

    try {
      // Get service worker registration
      const swRegistration = await this.omega.serviceWorker.registered;
      if (!swRegistration) {
        throw new Error('Service Worker not registered');
      }

      // Request notification permission if not already answered. Before the messaging SDK: a
      // click counts for a moment only, and a no needs no SDK
      const permission = Notification.permission === 'default'
        ? await this._askPermission()
        : Notification.permission;
      if (permission !== 'granted') {
        throw new Error('Notification permission denied');
      }

      // Get Firebase messaging
      const messaging = await this.omega.loadFirebaseMessaging();
      if (!messaging) {
        throw new Error('Firebase Messaging not initialized');
      }

      // Get FCM token
      const { getToken } = await import('firebase/messaging');
      const tokenOptions = { serviceWorkerRegistration: swRegistration };
      if (this._vapidKey) { tokenOptions.vapidKey = this._vapidKey; }
      const token = await getToken(messaging, tokenOptions);

      if (!token) {
        throw new Error('Failed to get FCM token');
      }

      // Save subscription info
      await this._saveSubscription(token);

      // Track in local storage
      const storage = this.omega.storage;
      storage.set('notifications', {
        subscribed: true,
        token: token,
        timestamp: new Date().toISOString(),
        uid: (await this.omega.auth.getUser()).uid
      });

      return { subscribed: true, token };
    } finally {
      this._requestInProgress = false;
    }
  }

  // Unsubscribe from push notifications
  async unsubscribe() {
    try {
      if (!this.isSupported()) {
        return false;
      }

      const messaging = await this.omega.loadFirebaseMessaging();
      const { deleteToken } = await import('firebase/messaging');

      if (messaging) {
        await deleteToken(messaging);
      }

      // Clear local storage
      const storage = this.omega.storage;
      storage.remove('notifications');

      return true;
    } catch (error) {
      console.error('Unsubscribe error:', error);
      throw error;
    }
  }

  // Request permission (without subscribing). With notifications off it is a plain no
  async requestPermission() {
    if (!this.isOn()) {
      return false;
    }

    try {
      if (!this.isSupported()) {
        throw new Error('Notifications not supported');
      }

      const permission = await this._askPermission();
      return permission === 'granted';
    } catch (error) {
      console.error('Request permission error:', error);
      return false;
    }
  }

  /**
   * Ask the browser, COUNT the asking and start its rest: the permission trio makes
   * the drop-off between being asked and saying yes visible.
   *
   * Only a question somebody can see counts: none for a permission that was answered, nor
   * outside a click where the browser wants one. A DISMISSED prompt leaves the
   * permission at 'default' and fires neither outcome on purpose: the visitor
   * denied nothing, and the gap between requested and answered is the dismissal.
   *
   * @returns {Promise<string>} The browser's permission after the ask.
   */
  async _askPermission() {
    // A browser with no `userActivation` does not say whether this is a click, so it counts there
    const prompted = Notification.permission === 'default'
      && (showsAnytime() || (navigator.userActivation?.isActive ?? true));
    const { analytics, storage } = this.omega;

    if (prompted) {
      storage.set(ASKED_AT, Date.now());
      analytics.event('notification_permission_request');
    }

    let permission;
    this._isAsking = true;

    try {
      permission = await Notification.requestPermission();
    } finally {
      this._isAsking = false;
    }

    if (prompted && permission === 'granted') {
      analytics.event('notification_permission_grant');
    } else if (prompted && permission === 'denied') {
      analytics.event('notification_permission_deny');
    }

    return permission;
  }

  // Get current FCM token, null until notifications are allowed: Firebase would ask by itself
  async getToken() {
    try {
      if (!this.isSupported() || Notification.permission !== 'granted') {
        return null;
      }

      // With none handed in, Firebase would look for a worker file of its own
      const swRegistration = await this.omega.serviceWorker.registered;
      if (!swRegistration) {
        return null;
      }

      const messaging = await this.omega.loadFirebaseMessaging();
      if (!messaging) {
        return null;
      }

      const { getToken } = await import('firebase/messaging');
      const tokenOptions = { serviceWorkerRegistration: swRegistration };
      if (this._vapidKey) { tokenOptions.vapidKey = this._vapidKey; }
      return await getToken(messaging, tokenOptions);
    } catch (error) {
      console.error('Get token error:', error);
      return null;
    }
  }

  // Listen for foreground messages
  async onMessage(callback) {
    try {
      if (!this.isSupported()) {
        return () => {};
      }

      const messaging = await this.omega.loadFirebaseMessaging();
      const { onMessage } = await import('firebase/messaging');

      if (!messaging) {
        return () => {};
      }

      return onMessage(messaging, (payload) => {
        console.log('Foreground message received:', payload);

        // Extract notification data - handle both payload.notification and payload.data formats
        const notificationData = payload.notification || payload.data || {};
        const { title, body, icon, badge, image, tag } = notificationData;

        // Not the worker's order, notification first: a page's Firebase hands a notification's click_action on only as fcmOptions.link
        const clickUrl = payload.data?.click_action
          || payload.data?.url
          || payload.fcmOptions?.link;

        // Show notification if we have at least a title
        if (title) {
          const notification = new Notification(title, {
            body: body || '',
            icon: icon || '/favicon.ico',
            badge: badge,
            image: image,
            tag: tag || 'default',
            data: { ...payload.data, clickUrl },
            requireInteraction: true,
            renotify: true
          });

          notification.onclick = (event) => {
            event.preventDefault();

            // Focus or open the target window
            if (clickUrl) {
              // Try to find an existing window/tab with this URL
              window.focus();
              window.open(clickUrl, '_blank');
            } else {
              // Just focus the current window if no URL
              window.focus();
            }

            notification.close();
          };
        }

        // Call the user's callback with the full payload
        if (callback) {
          callback(payload);
        }
      });
    } catch (error) {
      console.error('Message listener error:', error);
      return () => {};
    }
  }

  // Tie this browser's subscription to whoever is signed in, and never ask: the FCM token is read
  // again, saved to Firestore when it or its owner changed, and kept in localStorage. A token that
  // is gone clears the subscribed state. With notifications off it touches nothing
  async syncSubscription() {
    if (!this.isOn()) {
      return false;
    }

    try {
      const storage = this.omega.storage;
      const storedNotification = storage.get('notifications');

      const permission = typeof Notification !== 'undefined' ? Notification.permission : 'default';

      syncLogger.log('Starting sync:', { storedSubscribed: storedNotification?.subscribed, storedToken: storedNotification?.token?.slice(-8), permission });

      if (permission !== 'granted') {
        if (storedNotification?.subscribed) {
          syncLogger.log('Permission not granted — clearing localStorage');
          storage.set('notifications', { subscribed: false, token: null });
        } else {
          syncLogger.log('Permission not granted and not subscribed — nothing to do');
        }
        return false;
      }

      // Permission is granted — check if there's a live token (covers localStorage cleared, new browser, etc.)
      const currentToken = await this.getToken();

      if (!currentToken) {
        syncLogger.log('Token fetch returned null — clearing localStorage');
        storage.set('notifications', { subscribed: false, token: null });
        return false;
      }

      syncLogger.log('Token valid:', currentToken.slice(-8), storedNotification?.token ? (storedNotification.token.slice(-8) === currentToken.slice(-8) ? '(unchanged)' : `(CHANGED from ${storedNotification.token.slice(-8)})`) : '(recovered — localStorage was empty)');

      await this._saveSubscription(currentToken);

      storage.set('notifications', {
        subscribed: true,
        token: currentToken,
        uid: (await this.omega.auth.getUser()).uid,
        timestamp: new Date().toISOString(),
      });

      syncLogger.log('Sync complete — subscribed');
      return true;
    } catch (error) {
      syncLogger.error('Sync error:', error);
      return false;
    }
  }

  // Save subscription to Firestore
  async _saveSubscription(token) {
    try {
      const firestore = this.omega.firestore;
      // Whoever is still signing in is waited for: the token is read a while after it was asked for
      const user = await this.omega.auth.getUser();
      const storage = this.omega.storage;

      if (!token) {
        return;
      }

      const now = stamp();

      // Get context for client information
      const context = this.omega.utilities.getContext();
      const clientData = context.client;

      // The answer in effect now, as the account's own request gives it (activity.js)
      const trackingConsent = this.omega.getTrackingConsent?.() ?? null;

      // Reference to the notification document (ID is the token)
      const notificationDoc = firestore.doc(`notifications/${token}`);

      // Check if document already exists
      const existingDoc = await notificationDoc.get();
      const existingData = existingDoc.exists() ? existingDoc.data() : null;

      // Determine if we need to update
      const currentUid = user.uid;
      const existingOwner = existingData?.owner || null;
      const existingConsent = existingData?.trackingConsent;
      const hasNewAnswer = Object.keys({ ...existingConsent, ...trackingConsent })
        .some((key) => existingConsent?.[key] !== trackingConsent?.[key]);
      const needsUpdate = existingOwner !== currentUid || hasNewAnswer;

      // Create or update the document as needed
      if (!existingData) {
        // New subscription - create the document
        await notificationDoc.set({
          token,
          owner: currentUid,
          tags: ['general'],
          attribution: storage.get('attribution', {}),
          trackingConsent,
          context: { client: clientData },
          metadata: {
            created: now,
            updated: now,
          },
        });
      } else if (needsUpdate) {
        // Existing subscription needs update (its owner, or their answer on tracking, changed)
        // Use dot-notation to avoid overwriting metadata.created
        await notificationDoc.update({
          owner: currentUid,
          trackingConsent,
          context: { client: clientData },
          'metadata.updated': now,
        });
      }
      // If no update needed, do nothing

    } catch (error) {
      console.error('Save subscription error:', error);
      // Don't throw - this is not critical for the subscription process
    }
  }
}

export default Notifications;
