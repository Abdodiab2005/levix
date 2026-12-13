// Shared reaction bounds. Leaf module: the store and the engine both read it,
// and neither may import the other.
const candidateLimit = 100;
const MAX_IDENTITY_ALIASES = 4;

const WINDOW_MINUTES = Object.freeze([5, 10, 30, 60]);
const MAX_WINDOW_MS = Math.max(...WINDOW_MINUTES) * 60_000;

module.exports = { candidateLimit, MAX_IDENTITY_ALIASES, WINDOW_MINUTES, MAX_WINDOW_MS };
