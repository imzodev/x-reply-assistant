// Reply target scoring. Pure: the X content script reads the post from the
// DOM and passes plain numbers in; the options page renders its point table
// from the same constants, so the two can't drift apart.
//
// The best targets are posts that are taking off right now and still have
// few replies, so a new reply lands near the top while the views arrive.
// Who posted matters too: authors whose posts reliably move fast, accounts
// on the user's watchlist, and authors the user's replies have done well
// under (from imported X Analytics numbers) get extra points.

export const GOOD_TARGET_THRESHOLD = 60;

export const OPINION_REGEX = /\b(hot take|unpopular|change my mind|convince me|am i the only|controversial take)\b/i;
export const OPINION_PHRASES = ["hot take", "unpopular", "change my mind", "convince me", "am i the only", "controversial take"];

// Posts younger than this are treated as this old, so a 1-minute-old post
// with a handful of views doesn't look viral.
export const MIN_AGE_MINUTES = 5;

// Past this age the average speed since posting says little about how fast
// the post is moving now (a post that peaked overnight still averages high).
export const MAX_SPEED_AGE_HOURS = 12;

// [max age in hours, points, reason]
export const AGE_TIERS = [
  [1, 20, "just posted"],
  [3, 12, "recent"],
  [6, 5, null],
];

// [min rate, points], highest first. Sized for an ordinary timeline, where
// most posts move at 3–30 views/min; only the top tier is big-account
// territory. Likes are used when X hides the view count.
export const VIEW_SPEED_TIERS = [[100, 35], [30, 30], [10, 20], [3, 10]];
export const LIKE_SPEED_TIERS = [[2, 35], [0.6, 30], [0.2, 20], [0.06, 10]];
export const FAST_SPEED_POINTS = 30; // "rising fast" from here, "picking up" below

// "Room at the top" only counts from this many speed points (10+ views/min):
// a quiet post with zero replies isn't a good target.
export const ROOM_MIN_SPEED_POINTS = 20;
// [fewer than N replies, points, reason]
export const ROOM_TIERS = [
  [20, 20, "few replies yet"],
  [50, 12, "room near the top"],
  [150, 5, null],
];

export const QUESTION_POINTS = 10;
export const OPINION_POINTS = 15;

export const AUTHOR = {
  watchedPoints: 10,
  // Median speed of the author's posts seen in the user's feed.
  minSamples: 3,
  typicalTiers: [[30, 10, "fast author"], [10, 5, "fast author"]],
  // Median impressions of the user's replies to this author, relative to the
  // median of all their replies.
  minReplies: 2,
  replyLift: 1.5,
  replyLiftPoints: 10,
};

function tierFor(tiers, value) {
  return tiers.find(([min]) => value >= min) || null;
}

// Views (or likes) per minute since posting. null when the age is unknown.
export function speedOf(metrics, ageHours) {
  if (ageHours === null || !(ageHours >= 0)) return null;
  const minutes = Math.max(MIN_AGE_MINUTES, ageHours * 60);
  const byViews = metrics.views > 0;
  const rate = (byViews ? metrics.views : metrics.likes) / minutes;
  return {
    rate,
    byViews,
    label: `${formatRate(rate)} ${byViews ? "views" : "likes"}/min`,
  };
}

export function formatRate(rate) {
  return rate >= 10 ? String(Math.round(rate)) : rate.toFixed(1);
}

// `author` (optional): { watched, typicalRate, samples, replyLift, replyCount }.
export function scoreTarget({ text = "", metrics, ageHours, author = null }) {
  const reasons = [];
  let score = 0;
  const lower = text.toLowerCase();

  if (ageHours !== null && ageHours >= 0) {
    const tier = AGE_TIERS.find(([maxHours]) => ageHours < maxHours);
    if (tier) {
      score += tier[1];
      if (tier[2]) reasons.push(tier[2]);
    }
  }

  const speed = speedOf(metrics, ageHours);
  let speedPoints = 0;
  if (speed && ageHours < MAX_SPEED_AGE_HOURS) {
    speedPoints = tierFor(speed.byViews ? VIEW_SPEED_TIERS : LIKE_SPEED_TIERS, speed.rate)?.[1] || 0;
  }
  if (speedPoints > 0) {
    score += speedPoints;
    reasons.push(speedPoints >= FAST_SPEED_POINTS ? "rising fast" : "picking up");
  }
  if (speedPoints >= ROOM_MIN_SPEED_POINTS) {
    const tier = ROOM_TIERS.find(([fewerThan]) => metrics.replies < fewerThan);
    if (tier) {
      score += tier[1];
      if (tier[2]) reasons.push(tier[2]);
    }
  }

  if (lower.includes("?")) {
    score += QUESTION_POINTS;
    reasons.push("asks a question");
  }
  if (OPINION_REGEX.test(lower)) {
    score += OPINION_POINTS;
    reasons.push("invites takes");
  }

  if (author) {
    if (author.watched) {
      score += AUTHOR.watchedPoints;
      reasons.push("on your watchlist");
    }
    if (author.samples >= AUTHOR.minSamples && Number.isFinite(author.typicalRate)) {
      const tier = tierFor(AUTHOR.typicalTiers, author.typicalRate);
      if (tier) {
        score += tier[1];
        reasons.push(tier[2]);
      }
    }
    if (author.replyCount >= AUTHOR.minReplies && author.replyLift >= AUTHOR.replyLift) {
      score += AUTHOR.replyLiftPoints;
      reasons.push("your replies do well here");
    }
  }

  return { score: Math.min(100, score), reasons, speed: speed?.label || "", rate: speed?.rate ?? null };
}

// Rows for the options page's point table: [signal, condition, points].
export function scoreTableRows() {
  const rows = [];
  const group = (signal, items) => items.forEach(([condition, points], index) =>
    rows.push({ signal: index === 0 ? signal : "", span: index === 0 ? items.length : 0, condition, points }));

  group("Age", AGE_TIERS.map(([hours, points]) => [`< ${hours} h old`, points]));
  group("Speed†", VIEW_SPEED_TIERS.map(([rate, points]) => [`≥ ${rate} views/min`, points]));
  group("Room at top‡", ROOM_TIERS.map(([fewer, points]) => [`< ${fewer} replies`, points]));
  group("Reply-worthy", [["Contains a ?", QUESTION_POINTS], ["Opinion-bait phrase*", OPINION_POINTS]]);
  group("Author§", [
    ["On your watchlist", AUTHOR.watchedPoints],
    ...AUTHOR.typicalTiers.map(([rate, points]) => [`Usually ≥ ${rate} views/min`, points]),
    [`Your replies there get ${AUTHOR.replyLift}× your usual impressions`, AUTHOR.replyLiftPoints],
  ]);
  return rows;
}
