// The fresh-targets queue behind the panel on X: good reply targets the user
// scrolled past in the last while, so they can come back to them. Kept in
// chrome.storage.session (cleared when the browser closes), written only by
// the service worker, and shared by every X tab.

export const QUEUE_MIN_SCORE = 50;
// Posts from watched accounts are queued at any score while this fresh.
export const WATCHED_FRESH_HOURS = 1;
export const MAX_TARGETS = 40;
export const TARGET_MAX_AGE_HOURS = 6;
// Dropped when not seen again for this long (its numbers are stale by then).
export const TARGET_STALE_MINUTES = 120;
export const PANEL_LIMIT = 15;

const PATCH_KEYS = new Set(["draft", "replied", "dismissed"]);

function clip(value, max) {
  return String(value ?? "").slice(0, max);
}

function cleanTweet(tweet) {
  return {
    text: clip(tweet?.text, 4_000),
    quoted: clip(tweet?.quoted, 4_000),
    name: clip(tweet?.name, 100),
    handle: clip(tweet?.handle, 60),
    imageAlts: Array.isArray(tweet?.imageAlts) ? tweet.imageAlts.slice(0, 4).map((alt) => clip(alt, 500)) : [],
    imageUrls: Array.isArray(tweet?.imageUrls) ? tweet.imageUrls.slice(0, 4).map((url) => clip(url, 500)) : [],
  };
}

const finite = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);

function cleanIncoming(target, now) {
  const id = String(target?.id || "");
  if (!/^\d+$/.test(id)) return null;
  const postedAt = Number(target.postedAt);
  return {
    id,
    url: /^https:\/\/x\.com\/\w+\/status\/\d+$/.test(target.url) ? target.url : "",
    postedAt: Number.isFinite(postedAt) ? postedAt : now,
    views: finite(target.views),
    likes: finite(target.likes),
    replies: finite(target.replies),
    score: Math.max(0, Math.min(100, finite(target.score))),
    reasons: Array.isArray(target.reasons) ? target.reasons.slice(0, 10).map((reason) => clip(reason, 60)) : [],
    speed: clip(target.speed, 40),
    watched: Boolean(target.watched),
    tweet: cleanTweet(target.tweet),
    seenAt: now,
  };
}

function isLive(entry, now) {
  return (
    now - entry.postedAt < TARGET_MAX_AGE_HOURS * 3_600_000 &&
    now - entry.seenAt < TARGET_STALE_MINUTES * 60_000
  );
}

// Upsert freshly seen targets, keeping the user's flags (draft, replied,
// dismissed) and when each was first seen. Returns a new list.
export function mergeTargets(list, incoming, now = Date.now()) {
  const byId = new Map(list.filter((entry) => isLive(entry, now)).map((entry) => [entry.id, entry]));
  for (const raw of incoming) {
    const target = cleanIncoming(raw, now);
    if (!target) continue;
    const previous = byId.get(target.id);
    byId.set(target.id, {
      ...target,
      firstSeenAt: previous?.firstSeenAt ?? now,
      draft: previous?.draft || "",
      replied: previous?.replied || false,
      dismissed: previous?.dismissed || false,
    });
  }
  return [...byId.values()]
    .sort((a, b) => b.seenAt - a.seenAt)
    .slice(0, MAX_TARGETS);
}

export function patchTarget(list, id, patch) {
  return list.map((entry) => {
    if (entry.id !== String(id)) return entry;
    const next = { ...entry };
    for (const [key, value] of Object.entries(patch || {})) {
      if (!PATCH_KEYS.has(key)) continue;
      next[key] = key === "draft" ? clip(value, 2_000) : Boolean(value);
    }
    return next;
  });
}

// What the panel shows: live, not dismissed; open targets first (best score
// first), then the ones already replied to.
export function panelTargets(list, now = Date.now()) {
  return list
    .filter((entry) => isLive(entry, now) && !entry.dismissed)
    .sort((a, b) => Number(a.replied) - Number(b.replied) || b.score - a.score || b.postedAt - a.postedAt)
    .slice(0, PANEL_LIMIT);
}
