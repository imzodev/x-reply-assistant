// Reply log: every reply or post sent from X, with a snapshot of the post it
// answered (author, age, engagement, target score) and, once an X Analytics
// "Content" CSV is imported, how it performed. Stored apart from `settings`
// and `examples`; only the service worker writes it (see background.js), so
// appends and imports never race.

export const MAX_LOG = 2_000;

export async function loadReplyLog() {
  const stored = await chrome.storage.local.get("replyLog");
  return Array.isArray(stored.replyLog) ? stored.replyLog : [];
}

export async function saveReplyLog(log) {
  await chrome.storage.local.set({ replyLog: log.slice(0, MAX_LOG) });
}

/* ---------- CSV ---------- */

// RFC 4180 parser: quoted fields, doubled quotes, and newlines inside quotes.
export function parseCsv(source) {
  const text = source.replace(/^﻿/, "");
  const records = [];
  let record = [];
  let field = "";
  let quoted = false;

  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char !== '"') field += char;
      else if (text[i + 1] === '"') {
        field += '"';
        i++;
      } else quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === ",") {
      record.push(field);
      field = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[i + 1] === "\n") i++;
      record.push(field);
      records.push(record);
      record = [];
      field = "";
    } else field += char;
  }
  if (field || record.length) {
    record.push(field);
    records.push(record);
  }

  const [header = [], ...rows] = records;
  const keys = header.map((key) => key.trim().toLowerCase());
  return rows
    .filter((row) => row.some((value) => value.trim()))
    .map((row) => Object.fromEntries(keys.map((key, index) => [key, row[index] ?? ""])));
}

function csvCell(value) {
  if (value === null || value === undefined) return "";
  const text = String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function toCsv(columns, rows) {
  const lines = [columns.map(([name]) => csvCell(name)).join(",")];
  for (const row of rows) lines.push(columns.map(([, get]) => csvCell(get(row))).join(","));
  return lines.join("\r\n");
}

/* ---------- X Analytics import ---------- */

const STAT_COLUMNS = {
  impressions: "impressions",
  likes: "likes",
  engagements: "engagements",
  bookmarks: "bookmarks",
  shares: "shares",
  follows: "new follows",
  replies: "replies",
  reposts: "reposts",
  profileVisits: "profile visits",
  detailExpands: "detail expands",
  urlClicks: "url clicks",
};

// Rows of X Analytics' Content export ("Post id, Date, Post text, …") as
// stats records. Throws when the file is the daily Account overview export,
// which has no per-post rows.
export function analyticsRowsFromCsv(source) {
  const rows = parseCsv(source);
  if (!rows.length) throw new Error("The file has no rows.");
  if (!("post id" in rows[0]) || !("post text" in rows[0])) {
    throw new Error(
      "This isn't a per-post export. In X Analytics, open the Content tab and export from there.",
    );
  }

  return rows
    .filter((row) => /^\d+$/.test(row["post id"].trim()))
    .map((row) => {
      const stats = {
        postId: row["post id"].trim(),
        date: row.date || "",
        text: row["post text"] || "",
        link: row["post link"] || "",
      };
      for (const [key, column] of Object.entries(STAT_COLUMNS)) {
        stats[key] = Number(row[column]) || 0;
      }
      return stats;
    });
}

// X status IDs are snowflakes: the top bits are milliseconds since 2010-11-04.
export function snowflakeTime(id) {
  try {
    return Number(BigInt(id) >> 22n) + 1_288_834_974_657;
  } catch {
    return NaN;
  }
}

const ENTITIES = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'" };
// Links and bare domains, which X may rewrite to t.co in the export.
const LINK_REGEX = /(?:https?:\/\/)?[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}(?:\/\S*)?/gi;

// Text as compared between the log and the export.
export function matchKey(text) {
  return String(text)
    .replace(/&(?:amp|lt|gt|quot|#39);/g, (entity) => ENTITIES[entity])
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(LINK_REGEX, " ")
    .replace(/[​‍️]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

const MATCH_WINDOW_MS = 36 * 3_600_000; // export time vs. click time
const LOOSE_WINDOW_MS = 3 * 60_000; // prefix match needs a near-exact time
const PREFIX_CHARS = 20;

// Attach analytics rows to logged entries. A row matches the entry with the
// same text posted closest in time (the post ID gives the exact time). A row
// already attached to an entry just refreshes its numbers, so importing a
// later export updates everything. Mutates `log`.
export function attachAnalytics(log, statsRows) {
  const byPostId = new Map();
  for (const entry of log) if (entry.stats?.postId) byPostId.set(entry.stats.postId, entry);

  const importedAt = Date.now();
  let matched = 0;
  let updated = 0;

  for (const row of statsRows) {
    const { text, ...stats } = row;
    const record = { ...stats, importedAt };

    const linked = byPostId.get(row.postId);
    if (linked) {
      linked.stats = record;
      updated++;
      continue;
    }

    const postedAt = snowflakeTime(row.postId);
    const key = matchKey(text);
    let best = null;
    let bestGap = Infinity;
    for (const entry of log) {
      if (entry.stats?.postId || entry.platform !== "x") continue;
      const gap = Math.abs(entry.postedAt - postedAt);
      if (!(gap <= MATCH_WINDOW_MS) || gap >= bestGap) continue;

      const entryKey = matchKey(entry.text);
      const sameText = entryKey === key;
      const samePrefix =
        gap <= LOOSE_WINDOW_MS &&
        Math.min(entryKey.length, key.length) >= PREFIX_CHARS &&
        entryKey.slice(0, PREFIX_CHARS) === key.slice(0, PREFIX_CHARS);
      if (sameText || samePrefix) {
        best = entry;
        bestGap = gap;
      }
    }

    if (best) {
      best.stats = record;
      byPostId.set(row.postId, best);
      matched++;
    }
  }

  return { rows: statsRows.length, matched, updated, unmatched: statsRows.length - matched - updated };
}

/* ---------- export ---------- */

const isoTime = (ms) => (Number.isFinite(ms) ? new Date(ms).toISOString() : "");

const EXPORT_COLUMNS = [
  ["posted_at", (e) => isoTime(e.postedAt)],
  ["kind", (e) => e.kind],
  ["text", (e) => e.text],
  ["length", (e) => e.text.length],
  ["has_question", (e) => (e.text.includes("?") ? 1 : 0)],
  ["ai_draft", (e) => (e.draft ? 1 : 0)],
  ["edited", (e) => (e.draft ? (e.edited ? 1 : 0) : "")],
  ["tone", (e) => e.draft?.tone || ""],
  ["target_handle", (e) => e.target?.handle],
  ["target_name", (e) => e.target?.name],
  ["target_url", (e) => e.target?.url],
  ["target_text", (e) => e.target?.text],
  ["target_age_min", (e) => e.target?.ageMinutes],
  ["target_likes", (e) => e.target?.likes],
  ["target_replies", (e) => e.target?.replies],
  ["target_reposts", (e) => e.target?.reposts],
  ["target_views", (e) => e.target?.views],
  ["target_has_image", (e) => (e.target ? (e.target.hasImage ? 1 : 0) : "")],
  ["target_score", (e) => e.target?.score],
  ["target_reasons", (e) => e.target?.reasons?.join("; ")],
  ["post_link", (e) => e.stats?.link],
  ["impressions", (e) => e.stats?.impressions],
  ["engagements", (e) => e.stats?.engagements],
  ["likes", (e) => e.stats?.likes],
  ["replies", (e) => e.stats?.replies],
  ["reposts", (e) => e.stats?.reposts],
  ["bookmarks", (e) => e.stats?.bookmarks],
  ["profile_visits", (e) => e.stats?.profileVisits],
  ["new_follows", (e) => e.stats?.follows],
  ["detail_expands", (e) => e.stats?.detailExpands],
  ["url_clicks", (e) => e.stats?.urlClicks],
  ["stats_imported_at", (e) => isoTime(e.stats?.importedAt)],
];

export function replyLogCsv(log) {
  return toCsv(EXPORT_COLUMNS, log);
}
