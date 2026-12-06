// Insights from the reply log: which kinds of targets and replies got the
// most impressions, once X Analytics numbers are imported. Pure functions
// over the log entries (see reply-log.js and logReply in background.js).

import { handleKey, median } from "./authors.js";
import { MIN_AGE_MINUTES } from "./scoring.js";

// Buckets with fewer replies than this are shown but never called "best".
export const MIN_BUCKET = 3;
// Below this many measured replies the patterns are mostly noise.
export const RELIABLE_AT = 30;

const repliesWithStats = (log) =>
  log.filter((entry) => entry?.kind === "reply" && entry.stats && Number.isFinite(entry.stats.impressions));

function targetSpeed(target) {
  if (!target || !(target.views > 0) || !Number.isFinite(target.ageMinutes)) return null;
  return target.views / Math.max(MIN_AGE_MINUTES, target.ageMinutes);
}

function range(get, edges, format, names = null) {
  // edges: [0, 15, 60, ...] -> buckets [0,15), [15,60), ..., [last, ∞)
  const labels = names || edges.map((low, index) => {
    const high = edges[index + 1];
    return high === undefined ? `${format(low)} +` : `${format(low)}–${format(high)}`;
  });
  return {
    labels,
    bucket(entry) {
      const value = get(entry);
      if (!Number.isFinite(value)) return null;
      for (let index = edges.length - 1; index >= 0; index--) {
        if (value >= edges[index]) return labels[index];
      }
      return null;
    },
  };
}

const plain = (value) => String(value);

const HOURS = ["0–4", "4–8", "8–12", "12–16", "16–20", "20–24"];

export const DIMENSIONS = [
  {
    id: "age",
    label: "Post age when you replied",
    ...range((entry) => entry.target?.ageMinutes, [0, 15, 60, 180], plain, ["< 15 min", "15–60 min", "1–3 h", "3 h +"]),
  },
  {
    id: "speed",
    label: "Post speed when you replied (views/min)",
    ...range((entry) => targetSpeed(entry.target), [0, 3, 10, 30, 100], plain),
  },
  {
    id: "targetReplies",
    label: "Replies already on the post",
    ...range((entry) => entry.target?.replies, [0, 20, 50, 150], plain),
  },
  {
    id: "score",
    label: "Target score",
    ...range((entry) => entry.target?.score, [0, 40, 60, 80], plain),
  },
  {
    id: "source",
    label: "How you wrote it",
    labels: ["AI draft as is", "AI draft, edited", "Written yourself"],
    bucket: (entry) => (entry.draft ? (entry.edited ? "AI draft, edited" : "AI draft as is") : "Written yourself"),
  },
  {
    id: "tone",
    label: "Tone (AI drafts)",
    labels: null,
    bucket: (entry) => (entry.draft ? entry.draft.tone || "default" : null),
  },
  {
    id: "length",
    label: "Reply length (characters)",
    ...range((entry) => entry.text?.length, [0, 60, 120, 200], plain),
  },
  {
    id: "question",
    label: "Your reply asks a question",
    labels: ["Yes", "No"],
    bucket: (entry) => (String(entry.text || "").includes("?") ? "Yes" : "No"),
  },
  {
    id: "hour",
    label: "Time of day you replied",
    labels: HOURS,
    bucket: (entry) => {
      const hour = new Date(entry.postedAt).getHours();
      return Number.isFinite(hour) ? HOURS[Math.floor(hour / 4)] : null;
    },
  },
];

function summarize(entries) {
  const impressions = entries.map((entry) => entry.stats.impressions);
  return {
    count: entries.length,
    medianImpressions: median(impressions) ?? 0,
    profileVisits: entries.reduce((sum, entry) => sum + (entry.stats.profileVisits || 0), 0),
    follows: entries.reduce((sum, entry) => sum + (entry.stats.follows || 0), 0),
  };
}

// { overall, dimensions: [{ id, label, rows: [{ label, count, medianImpressions,
// profileVisits, follows, best }] }], authors: [...] }
export function buildInsights(log) {
  const measured = repliesWithStats(log);
  const overall = summarize(measured);

  const dimensions = DIMENSIONS.map((dimension) => {
    const groups = new Map();
    for (const entry of measured) {
      const label = dimension.bucket(entry);
      if (label === null || label === undefined) continue;
      if (!groups.has(label)) groups.set(label, []);
      groups.get(label).push(entry);
    }
    const order = dimension.labels || [...groups.keys()].sort();
    const rows = order
      .filter((label) => groups.has(label))
      .map((label) => ({ label, ...summarize(groups.get(label)), best: false }));
    const eligible = rows.filter((row) => row.count >= MIN_BUCKET);
    if (eligible.length >= 2) {
      eligible.reduce((best, row) => (row.medianImpressions > best.medianImpressions ? row : best)).best = true;
    }
    return { id: dimension.id, label: dimension.label, rows };
  }).filter((dimension) => dimension.rows.length);

  return { overall, dimensions, authors: topAuthors(measured, overall.medianImpressions) };
}

function groupByAuthor(measured) {
  const groups = new Map();
  for (const entry of measured) {
    const key = handleKey(entry.target?.handle);
    if (!key) continue;
    if (!groups.has(key)) groups.set(key, { handle: entry.target.handle, name: entry.target.name || "", entries: [] });
    groups.get(key).entries.push(entry);
  }
  return groups;
}

function topAuthors(measured, overallMedian, limit = 10) {
  return [...groupByAuthor(measured).values()]
    .map(({ handle, name, entries }) => {
      const summary = summarize(entries);
      return { handle, name, ...summary, lift: overallMedian > 0 ? summary.medianImpressions / overallMedian : null };
    })
    .sort((a, b) => b.medianImpressions - a.medianImpressions || b.count - a.count)
    .slice(0, limit);
}

// Per author: how many measured replies and how their median impressions
// compare with the user's overall median. Feeds the score's author points.
export function authorReplyStats(log) {
  const measured = repliesWithStats(log);
  const overallMedian = median(measured.map((entry) => entry.stats.impressions));
  const stats = {};
  if (!overallMedian) return stats;
  for (const [key, { entries }] of groupByAuthor(measured)) {
    stats[key] = {
      count: entries.length,
      lift: median(entries.map((entry) => entry.stats.impressions)) / overallMedian,
    };
  }
  return stats;
}
