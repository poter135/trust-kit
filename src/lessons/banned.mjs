// Strings that must never appear in trust-kit's core (src/) or library (lessons/): project names and project paths.
// The boundaries test skips this one file when scanning; `lessons export` checks exported lessons against it.
export const BANNED = Object.freeze(['Vwake', 'vwake', 'functions/src', 'lib/features']);
