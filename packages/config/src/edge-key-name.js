/**
 * The edge key's `.env` name, alone and loading nothing: a reader of the name must not carry the
 * public suffix list that edge-key.js, which holds everything else about the key, can load.
 */

const EDGE_KEY = 'OMEGA_EDGE_KEY';

module.exports = { EDGE_KEY };
