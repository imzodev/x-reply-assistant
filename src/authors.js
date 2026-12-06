// Author memory and the watchlist.
//
// While the user scrolls X, the content script reports how fast each post it
// sees is moving (views per minute since posting). Per author we keep the
// last few of those speeds; their median is the author's "typical speed",
// which tells a reliably viral account from one that got lucky once.
// Everything stays in chrome.storage.local and is written only by the
// service worker.

export const MAX_AUTHORS = 1_500;
export const MAX_SAMPLES = 8;
// Very young posts give noisy speeds; old ones have stopped moving.
export const SAMPLE_MIN_AGE_MINUTES = 15;
export const SAMPLE_MAX_AGE_HOURS = 24;
export const MAX_WATCHLIST = 200;

export function handleKey(handle) {
  const value = String(handle || "").trim().toLowerCase();
  if (!/^@[\w]{1,30}$/.test(value)) return "";
  return value;
}

export function median(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

// Apply sightings ({ handle, name, id, rate }) to the authors record
// ({ "@key": { h, n, s: [[postId, rate, at]], seen } }). A post seen again
// replaces its earlier sample. Mutates and returns `authors`.
export function addSightings(authors, sightings, now = Date.now()) {
  for (const sighting of sightings) {
    const key = handleKey(sighting?.handle);
    const id = String(sighting?.id || "");
    const rate = Number(sighting?.rate);
    if (!key || !/^\d+$/.test(id) || !Number.isFinite(rate) || rate < 0) continue;

    const record = authors[key] || (authors[key] = { h: String(sighting.handle).trim(), n: "", s: [], seen: 0 });
    if (sighting.name) record.n = String(sighting.name).slice(0, 100);
    record.s = record.s.filter(([postId]) => postId !== id);
    record.s.push([id, Math.round(rate * 100) / 100, now]);
    if (record.s.length > MAX_SAMPLES) record.s = record.s.slice(-MAX_SAMPLES);
    record.seen = now;
  }

  const keys = Object.keys(authors);
  if (keys.length > MAX_AUTHORS) {
    keys
      .sort((a, b) => authors[a].seen - authors[b].seen)
      .slice(0, keys.length - MAX_AUTHORS)
      .forEach((key) => delete authors[key]);
  }
  return authors;
}

export function typicalRate(record) {
  return median((record?.s || []).map(([, rate]) => rate));
}

// What the content script needs to score posts: one profile per author that
// has enough samples, is watched, or has reply results.
// `replyStats`: { "@key": { count, lift } } from insights.authorReplyStats.
export function authorProfiles(authors, watchlist, replyStats = {}) {
  const watched = new Set(watchlist.map((entry) => handleKey(entry.handle)));
  const keys = new Set([...Object.keys(authors), ...watched, ...Object.keys(replyStats)]);
  const profiles = {};
  for (const key of keys) {
    if (!key) continue;
    const record = authors[key];
    const samples = record?.s.length || 0;
    const reply = replyStats[key];
    if (samples < 3 && !watched.has(key) && !reply) continue;
    profiles[key] = {
      typicalRate: typicalRate(record),
      samples,
      watched: watched.has(key),
      replyLift: reply?.lift ?? null,
      replyCount: reply?.count || 0,
    };
  }
  return profiles;
}

// Authors whose posts move fastest in the user's feed, for the watchlist
// suggestions on the options page.
export function fastestAuthors(authors, watchlist, limit = 10) {
  const watched = new Set(watchlist.map((entry) => handleKey(entry.handle)));
  return Object.entries(authors)
    .filter(([key, record]) => record.s.length >= 3 && !watched.has(key))
    .map(([, record]) => ({ handle: record.h, name: record.n, typicalRate: typicalRate(record), samples: record.s.length }))
    .sort((a, b) => b.typicalRate - a.typicalRate)
    .slice(0, limit);
}

// Add or remove a handle. Returns the new list (newest first).
export function setWatched(watchlist, handle, watched, now = Date.now()) {
  const trimmed = String(handle || "").trim().replace(/^https?:\/\/(?:www\.)?(?:x|twitter)\.com\//i, "");
  const display = trimmed.startsWith("@") ? trimmed : `@${trimmed}`;
  const key = handleKey(display);
  if (!key) throw new Error("That isn't a valid X handle.");
  const rest = watchlist.filter((entry) => handleKey(entry.handle) !== key);
  if (!watched) return rest;
  return [{ handle: display, addedAt: now }, ...rest].slice(0, MAX_WATCHLIST);
}
