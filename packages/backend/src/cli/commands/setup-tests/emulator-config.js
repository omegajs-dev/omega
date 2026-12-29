const BaseTest = require('./base-test');
const { writeJson } = require('@omega.js/devkit/write-json');
const path = require('path');
const _ = require('lodash');
const { CLASSIC_PORTS } = require('@omega.js/config');
const { loadJSON } = require('./helpers');

// The emulators a brand's firebase.json must declare. Only the names are this
// file's (`CLASSIC_PORTS` also carries the website, livereload and cdp, which
// firebase.json knows nothing about); the numbers have ONE home, that map, which
// the port allocator reads too.
const EMULATOR_NAMES = ['auth', 'functions', 'firestore', 'database', 'hosting', 'storage', 'pubsub', 'ui'];
// The servers firebase-tools starts beside them, with a port it picks by itself where none is named.
// A brand declares none; `websocket` is Firestore's, and so no emulator of its own.
const FIREBASE_SERVERS = ['hub', 'logging', 'eventarc', 'tasks'];
const DEFAULT_EMULATOR_PORTS = Object.fromEntries([...EMULATOR_NAMES, ...FIREBASE_SERVERS, 'websocket'].map((name) => [name, CLASSIC_PORTS[name]]));

/** Where a firebase config names a port, as a lodash path. */
function portPath(name) {
  return name === 'websocket' ? ['emulators', 'firestore', 'websocketPort'] : ['emulators', name, 'port'];
}

/**
 * Load a project's emulator ports from firebase.json, falling back to the
 * classic defaults. ONE home: emulator.js, test-stack.js, firebase-init.js and
 * the rest import this instead of carrying their own copies.
 * @param {string} projectDir - Firebase project directory.
 * @returns {object} Name → port map.
 */
function loadEmulatorPorts(projectDir) {
  const emulatorPorts = { ...DEFAULT_EMULATOR_PORTS };

  try {
    const firebaseConfig = loadJSON(path.join(projectDir, 'firebase.json'));
    for (const name of Object.keys(DEFAULT_EMULATOR_PORTS)) {
      emulatorPorts[name] = _.get(firebaseConfig, portPath(name)) || DEFAULT_EMULATOR_PORTS[name];
    }
  } catch (error) {
    console.warn(`Warning: Could not parse firebase.json: ${error.message}`);
  }

  return emulatorPorts;
}

/**
 * Put a run's ports in a firebase config: the twin of loadEmulatorPorts. An emulator the config does not
 * declare stays out, since a port alone would start it.
 * @param {object} firebaseConfig - The parsed firebase.json, changed in place.
 * @param {object} emulatorPorts - The run's resolved name to port map; a name firebase knows nothing of is passed over.
 * @returns {object} The same config.
 */
function setEmulatorPorts(firebaseConfig, emulatorPorts) {
  for (const [name, port] of Object.entries(emulatorPorts)) {
    const place = portPath(name);
    if (FIREBASE_SERVERS.includes(name) || _.has(firebaseConfig, place.slice(0, -1))) _.set(firebaseConfig, place, port);
  }
  return firebaseConfig;
}

const REQUIRED_EMULATORS = {
  auth: { port: DEFAULT_EMULATOR_PORTS.auth },
  functions: { port: DEFAULT_EMULATOR_PORTS.functions },
  firestore: { port: DEFAULT_EMULATOR_PORTS.firestore },
  database: { port: DEFAULT_EMULATOR_PORTS.database },
  hosting: { port: DEFAULT_EMULATOR_PORTS.hosting },
  storage: { port: DEFAULT_EMULATOR_PORTS.storage },
  pubsub: { port: DEFAULT_EMULATOR_PORTS.pubsub },
  ui: { enabled: true, port: DEFAULT_EMULATOR_PORTS.ui },
};

class EmulatorConfigTest extends BaseTest {
  getName() {
    return 'emulator config in firebase.json';
  }

  async run() {
    const emulators = this.self.firebaseJSON?.emulators;

    if (!emulators) {
      return false;
    }

    // Check each required emulator
    for (const [name, config] of Object.entries(REQUIRED_EMULATORS)) {
      if (!emulators[name]) {
        return false;
      }

      // Check all required properties
      for (const [key, value] of Object.entries(config)) {
        if (emulators[name][key] !== value) {
          return false;
        }
      }
    }

    // Check singleProjectMode
    if (emulators.singleProjectMode !== true) {
      return false;
    }

    return true;
  }

  async fix() {
    // Set each emulator config
    for (const [name, config] of Object.entries(REQUIRED_EMULATORS)) {
      for (const [key, value] of Object.entries(config)) {
        _.set(this.self.firebaseJSON, `emulators.${name}.${key}`, value);
      }
    }

    // Set singleProjectMode
    _.set(this.self.firebaseJSON, 'emulators.singleProjectMode', true);

    // Write updated config
    writeJson(`${this.self.firebaseProjectPath}/firebase.json`, this.self.firebaseJSON);
  }
}

module.exports = EmulatorConfigTest;
module.exports.DEFAULT_EMULATOR_PORTS = DEFAULT_EMULATOR_PORTS;
module.exports.loadEmulatorPorts = loadEmulatorPorts;
module.exports.setEmulatorPorts = setEmulatorPorts;
