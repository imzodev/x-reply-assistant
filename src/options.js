import {
  EXAMPLES_IN_PROMPT,
  MAX_EXAMPLES,
  PROVIDERS,
  TONES,
  loadExamples,
  loadSettings,
  saveExamples,
  saveSettings,
} from "./shared.js";
import { analyticsRowsFromCsv, loadReplyLog, replyLogCsv } from "./reply-log.js";
import { scoreTableRows } from "./scoring.js";
import { fastestAuthors } from "./authors.js";
import { MIN_BUCKET, RELIABLE_AT, buildInsights } from "./insights.js";

const $ = (id) => document.getElementById(id);
let settings;
let activeProvider;

function fillTones() {
  const toneSelect = $("tone");
  toneSelect.replaceChildren();
  for (const [id, tone] of Object.entries(TONES)) {
    const option = document.createElement("option");
    option.value = id;
    option.textContent = tone.label;
    toneSelect.appendChild(option);
  }
}

function ensureProvider(provider) {
  return Object.hasOwn(PROVIDERS, provider) ? provider : "openai";
}

function stashProviderFields(provider = activeProvider) {
  if (!provider || !settings) return;
  settings.apiKeys[provider] = $("apiKey").value.trim();
  settings.models[provider] = $("model").value.trim();
  settings.baseURLs[provider] = $("baseURL").value.trim();
}

function renderProviderFields() {
  const providerId = ensureProvider($("provider").value);
  const provider = PROVIDERS[providerId];
  activeProvider = providerId;

  $("apiKey").value = settings.apiKeys[providerId] || "";
  $("apiKey").placeholder = provider.keyHint;
  $("model").value = settings.models[providerId] || "";
  $("model").placeholder = provider.defaultModel;
  $("modelHint").textContent = `Default: ${provider.defaultModel}`;
  $("baseURL").value = settings.baseURLs[providerId] || "";
  $("baseURL").placeholder = provider.baseURL;
  $("baseHint").textContent = `Default: ${provider.baseURL}`;
}

function render() {
  settings.provider = ensureProvider(settings.provider);
  $("provider").value = settings.provider;
  $("tone").value = Object.hasOwn(TONES, settings.tone) ? settings.tone : "general";
  $("customTone").value = settings.customTone || "";
  $("customToneWrap").classList.toggle("hidden", $("tone").value !== "custom");
  $("persona").value = settings.persona || "";
  $("language").value = settings.language || "auto";
  $("maxChars").value = settings.maxChars;
  $("linkedinMaxChars").value = settings.linkedinMaxChars;
  $("temperature").value = settings.temperature;
  $("analyzeImages").checked = settings.analyzeImages !== false;
  $("autoDraft").checked = settings.autoDraft !== false;
  $("styleNotes").value = settings.styleNotes || "";
  renderProviderFields();
}

function collectForm() {
  stashProviderFields();
  settings.provider = ensureProvider($("provider").value);
  settings.tone = Object.hasOwn(TONES, $("tone").value) ? $("tone").value : "general";
  settings.customTone = $("customTone").value.trim();
  settings.persona = $("persona").value.trim();
  settings.language = $("language").value.trim() || "auto";
  settings.maxChars = Math.min(280, Math.max(40, Math.round(Number($("maxChars").value) || 240)));
  settings.linkedinMaxChars = Math.min(1250, Math.max(40, Math.round(Number($("linkedinMaxChars").value) || 400)));

  settings.analyzeImages = $("analyzeImages").checked;
  settings.autoDraft = $("autoDraft").checked;
  settings.styleNotes = $("styleNotes").value.trim();

  const temperature = Number($("temperature").value);
  settings.temperature = Number.isFinite(temperature)
    ? Math.min(2, Math.max(0, temperature))
    : 0.9;
}

async function ensureHostPermission(baseURL) {
  if (!baseURL) return true;

  try {
    const url = new URL(baseURL);
    if (url.protocol !== "https:") return false;
    const originPattern = `${url.origin}/*`;
    if (await chrome.permissions.contains({ origins: [originPattern] })) return true;
    return await chrome.permissions.request({ origins: [originPattern] });
  } catch {
    return false;
  }
}

function setStatus(message, isError = false) {
  const status = $("status");
  status.textContent = message;
  status.style.color = isError ? "#d92d20" : "#16a34a";
}

function setBusy(isBusy) {
  $("save").disabled = isBusy;
  $("test").disabled = isBusy;
}

async function persistSettings() {
  collectForm();
  const baseURL = settings.baseURLs[settings.provider];
  if (baseURL && !(await ensureHostPermission(baseURL))) {
    throw new Error("Permission for the custom HTTPS base URL was denied or the URL is invalid.");
  }
  await saveSettings(settings);
}

async function save() {
  setBusy(true);
  try {
    await persistSettings();
    setStatus("Saved ✓");
  } catch (error) {
    setStatus(error?.message || String(error), true);
  } finally {
    setBusy(false);
  }
}

async function test() {
  setBusy(true);
  try {
    await persistSettings();
    setStatus("Testing…");
    const response = await chrome.runtime.sendMessage({ type: "TEST_CONNECTION" });
    if (!response?.ok) throw new Error(response?.error || "Connection test failed.");
    setStatus(`OK: ${response.text}`);
  } catch (error) {
    setStatus(error?.message || String(error), true);
  } finally {
    setBusy(false);
  }
}

/* ---------- train your voice ---------- */

let examples = [];
let editingId = null;
// The AI draft currently in the reply box, saved alongside the edit.
let currentSample = "";

function setTrainStatus(message, isError = false) {
  const status = $("trainStatus");
  status.textContent = message;
  status.style.color = isError ? "#d92d20" : "#16a34a";
}

function setTrainBusy(isBusy) {
  $("trainGenerate").disabled = isBusy;
  $("trainSave").disabled = isBusy;
}

function resetTrainForm() {
  editingId = null;
  currentSample = "";
  $("trainPost").value = "";
  $("trainReply").value = "";
  $("trainSave").textContent = "Save example";
  $("trainCancel").classList.add("hidden");
}

function renderExamples() {
  const list = $("exampleList");
  list.replaceChildren();

  for (const example of examples) {
    const item = document.createElement("li");
    item.className = `example${example.id === editingId ? " editing" : ""}`;

    const post = document.createElement("div");
    post.className = "example-post";
    post.textContent = example.post;
    post.title = example.post;

    const reply = document.createElement("div");
    reply.className = "example-reply";
    reply.textContent = example.reply;

    const meta = document.createElement("div");
    meta.className = "example-meta";
    const badge = document.createElement("span");
    badge.className = "badge";
    badge.textContent = example.platform === "linkedin" ? "LinkedIn" : "X";
    const edit = document.createElement("button");
    edit.type = "button";
    edit.className = "secondary";
    edit.textContent = "Edit";
    edit.addEventListener("click", () => editExample(example.id));
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "secondary";
    remove.textContent = "Delete";
    remove.addEventListener("click", () => deleteExample(example.id));
    meta.append(badge, edit, remove);

    item.append(post, reply, meta);
    list.appendChild(item);
  }

  const count = examples.length;
  $("exampleCount").textContent = count
    ? `${count} example${count === 1 ? "" : "s"} saved. The ${EXAMPLES_IN_PROMPT} most recent per platform are used.`
    : "";
}

async function generateSample() {
  const post = $("trainPost").value.trim();
  if (!post) {
    setTrainStatus("Paste a post first.", true);
    return;
  }

  setTrainBusy(true);
  setTrainStatus("Generating…");
  try {
    const response = await chrome.runtime.sendMessage({
      type: "GENERATE_REPLY",
      platform: $("trainPlatform").value,
      tweet: { text: post, quoted: "", name: "", handle: "", imageAlts: [], imageUrls: [] },
      tone: null,
    });
    if (!response?.ok) throw new Error(response?.error || "Reply generation failed.");
    currentSample = response.text;
    $("trainReply").value = response.text;
    $("trainReply").focus();
    setTrainStatus("Edit the reply until it sounds like you, then save.");
  } catch (error) {
    setTrainStatus(error?.message || String(error), true);
  } finally {
    setTrainBusy(false);
  }
}

async function saveExample() {
  const post = $("trainPost").value.trim();
  const reply = $("trainReply").value.trim();
  if (!post || !reply) {
    setTrainStatus("Both the post and your reply are needed.", true);
    return;
  }

  const fields = { platform: $("trainPlatform").value, post, reply, sample: currentSample };
  const existing = examples.find((example) => example.id === editingId);
  if (existing) {
    Object.assign(existing, fields);
  } else {
    examples.unshift({ id: crypto.randomUUID(), createdAt: Date.now(), ...fields });
  }

  setTrainBusy(true);
  try {
    examples = examples.slice(0, MAX_EXAMPLES);
    await saveExamples(examples);
    resetTrainForm();
    renderExamples();
    refreshStyle(existing ? "Example updated ✓ Style rules updated." : "Example saved ✓ Style rules updated.");
  } catch (error) {
    setTrainStatus(error?.message || String(error), true);
  } finally {
    setTrainBusy(false);
  }
}

// Ask the worker to update the style notes from the current examples. The
// new notes arrive through `chrome.storage.onChanged` (see below).
async function refreshStyle(doneMessage) {
  $("summarizeStyle").disabled = true;
  setTrainStatus("Updating your style rules…");
  try {
    const response = await chrome.runtime.sendMessage({ type: "REFRESH_STYLE" });
    if (!response?.ok) throw new Error(response?.error || "Could not update your style rules.");
    setTrainStatus(doneMessage);
  } catch (error) {
    setTrainStatus(error?.message || String(error), true);
  } finally {
    $("summarizeStyle").disabled = false;
  }
}

function editExample(id) {
  const example = examples.find((candidate) => candidate.id === id);
  if (!example) return;
  editingId = id;
  currentSample = example.sample || "";
  $("trainPlatform").value = example.platform === "linkedin" ? "linkedin" : "x";
  $("trainPost").value = example.post;
  $("trainReply").value = example.reply;
  $("trainSave").textContent = "Update example";
  $("trainCancel").classList.remove("hidden");
  setTrainStatus("");
  renderExamples();
  $("trainReply").focus();
}

async function deleteExample(id) {
  examples = examples.filter((example) => example.id !== id);
  if (editingId === id) resetTrainForm();
  try {
    await saveExamples(examples);
    renderExamples();
    refreshStyle("Example deleted. Style rules updated.");
  } catch (error) {
    setTrainStatus(error?.message || String(error), true);
    renderExamples();
  }
}

/* ---------- reply log ---------- */

function setLogStatus(message, isError = false) {
  const status = $("replyLogStatus");
  status.textContent = message;
  status.style.color = isError ? "#d92d20" : "#16a34a";
}

function renderReplyLogSummary(log) {
  const replies = log.filter((entry) => entry.kind === "reply").length;
  const withStats = log.filter((entry) => entry.stats).length;
  const oldest = log.at(-1)?.postedAt;
  $("replyLogSummary").textContent = log.length
    ? `${log.length} logged (${replies} replies) since ${new Date(oldest).toLocaleDateString()}. ` +
      `${withStats} have X Analytics numbers.`
    : "Nothing logged yet. Post a reply on X to start.";
}

// Opening a file picker closes the toolbar popup, so the import runs from
// the settings page in a tab instead.
function isPopup() {
  try {
    return chrome.extension.getViews({ type: "popup" }).includes(window);
  } catch {
    return false;
  }
}

async function importAnalyticsFile(file) {
  setLogStatus("Importing…");
  try {
    const rows = analyticsRowsFromCsv(await file.text());
    const response = await chrome.runtime.sendMessage({ type: "IMPORT_ANALYTICS", rows });
    if (!response?.ok) throw new Error(response?.error || "Import failed.");
    const { matched, updated, unmatched } = response;
    setLogStatus(
      `${rows.length} posts in the file: ${matched} newly matched, ${updated} updated, ` +
        `${unmatched} not in the log (posted before logging started, or from another device).`,
    );
  } catch (error) {
    setLogStatus(error?.message || String(error), true);
  }
}

async function exportReplyLog() {
  const log = await loadReplyLog();
  if (!log.length) {
    setLogStatus("The log is empty.", true);
    return;
  }
  const blob = new Blob(["﻿" + replyLogCsv(log)], { type: "text/csv" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = `reply-log-${new Date().toISOString().slice(0, 10)}.csv`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
}

async function clearReplyLog() {
  if (!confirm("Delete every logged reply and its imported numbers? This can't be undone.")) return;
  const response = await chrome.runtime.sendMessage({ type: "CLEAR_REPLY_LOG" });
  setLogStatus(response?.ok ? "Log cleared." : response?.error || "Could not clear the log.", !response?.ok);
}

function initReplyLog() {
  loadReplyLog().then(renderReplyLogSummary);
  if (location.hash === "#reply-log") $("replyLogSection").open = true;

  $("importAnalytics").addEventListener("click", () => {
    if (isPopup()) {
      chrome.tabs.create({ url: chrome.runtime.getURL("options.html#reply-log") });
      window.close();
      return;
    }
    $("analyticsFile").click();
  });
  $("analyticsFile").addEventListener("change", (event) => {
    const [file] = event.target.files;
    event.target.value = "";
    if (file) importAnalyticsFile(file);
  });
  $("exportReplyLog").addEventListener("click", exportReplyLog);
  $("clearReplyLog").addEventListener("click", clearReplyLog);

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.replyLog) {
      renderReplyLogSummary(Array.isArray(changes.replyLog.newValue) ? changes.replyLog.newValue : []);
    }
  });
}

/* ---------- score table ---------- */

function renderScoreTable() {
  const body = $("scoreTableBody");
  body.replaceChildren(
    ...scoreTableRows().map(({ signal, span, condition, points }) => {
      const row = document.createElement("tr");
      if (span) {
        const cell = document.createElement("td");
        cell.rowSpan = span;
        cell.textContent = signal;
        row.appendChild(cell);
      }
      const conditionCell = document.createElement("td");
      conditionCell.textContent = condition;
      const pointsCell = document.createElement("td");
      pointsCell.className = "num";
      pointsCell.textContent = String(points);
      row.append(conditionCell, pointsCell);
      return row;
    }),
  );
}

/* ---------- watchlist ---------- */

const profileUrl = (handle) => `https://x.com/${String(handle).replace(/^@/, "")}`;
const formatNumber = (value) => Math.round(value).toLocaleString();
const formatRate = (rate) => (rate >= 10 ? String(Math.round(rate)) : rate.toFixed(1));

function setWatchStatus(message, isError = false) {
  const status = $("watchStatus");
  status.textContent = message;
  status.style.color = isError ? "#d92d20" : "#16a34a";
}

// One person row: linked handle, optional name, a stat, and a button.
function personRow({ handle, name, stat, action, onAction }) {
  const item = document.createElement("li");
  const who = document.createElement("div");
  who.className = "who";
  const link = document.createElement("a");
  link.href = profileUrl(handle);
  link.target = "_blank";
  link.rel = "noopener";
  link.textContent = handle;
  who.appendChild(link);
  if (name) {
    const nameSpan = document.createElement("span");
    nameSpan.textContent = name;
    who.appendChild(nameSpan);
  }
  item.appendChild(who);
  if (stat) {
    const statSpan = document.createElement("span");
    statSpan.className = "stat";
    statSpan.textContent = stat;
    item.appendChild(statSpan);
  }
  if (action) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "secondary";
    button.textContent = action;
    button.addEventListener("click", onAction);
    item.appendChild(button);
  }
  return item;
}

function emptyRow(text) {
  const item = document.createElement("li");
  item.className = "empty";
  item.textContent = text;
  return item;
}

async function setWatch(handle, watched) {
  const response = await chrome.runtime.sendMessage({ type: "SET_WATCH", handle, watched });
  if (!response?.ok) throw new Error(response?.error || "Couldn't update the watchlist.");
  return response.watchlist;
}

async function renderWatchlist() {
  // Pending sightings live in the worker's memory for a few seconds.
  await chrome.runtime.sendMessage({ type: "FLUSH_AUTHORS" }).catch(() => {});
  const stored = await chrome.storage.local.get(["watchlist", "authors"]);
  const watchlist = Array.isArray(stored.watchlist) ? stored.watchlist : [];
  const authors = stored.authors && typeof stored.authors === "object" ? stored.authors : {};

  $("watchList").replaceChildren(
    ...(watchlist.length
      ? watchlist.map((entry) =>
          personRow({
            handle: entry.handle,
            action: "Remove",
            onAction: () => toggleFromOptions(entry.handle, false),
          }),
        )
      : [emptyRow("No accounts yet.")]),
  );

  const fast = fastestAuthors(authors, watchlist);
  $("fastAuthors").replaceChildren(
    ...(fast.length
      ? fast.map((author) =>
          personRow({
            handle: author.handle,
            name: author.name,
            stat: `${formatRate(author.typicalRate)}/min`,
            action: "Watch",
            onAction: () => toggleFromOptions(author.handle, true),
          }),
        )
      : [emptyRow("Scroll your X feed for a while; authors show up once 3 of their posts have been seen.")]),
  );
}

async function toggleFromOptions(handle, watched) {
  try {
    await setWatch(handle, watched);
    setWatchStatus(watched ? `Watching ${handle} ✓` : `Removed ${handle}.`);
    await renderWatchlist();
    renderInsights();
  } catch (error) {
    setWatchStatus(error?.message || String(error), true);
  }
}

function initWatchlist() {
  if (location.hash === "#watchlist") $("watchSection").open = true;
  $("watchSection").addEventListener("toggle", () => {
    if ($("watchSection").open) renderWatchlist();
  });
  const add = async () => {
    const handle = $("watchHandle").value.trim();
    if (!handle) return;
    try {
      await setWatch(handle, true);
      $("watchHandle").value = "";
      setWatchStatus("Added ✓");
      await renderWatchlist();
    } catch (error) {
      setWatchStatus(error?.message || String(error), true);
    }
  };
  $("watchAdd").addEventListener("click", add);
  $("watchHandle").addEventListener("keydown", (event) => {
    if (event.key === "Enter") add();
  });
}

/* ---------- insights ---------- */

function insightTable(caption, rows, firstColumn) {
  const table = document.createElement("table");
  table.className = "insight-table";
  const captionElement = document.createElement("caption");
  captionElement.textContent = caption;
  table.appendChild(captionElement);

  const head = document.createElement("tr");
  for (const label of [firstColumn, "Replies", "Median impr.", "Profile visits", "Follows"]) {
    const th = document.createElement("th");
    th.scope = "col";
    th.textContent = label;
    head.appendChild(th);
  }
  const thead = document.createElement("thead");
  thead.appendChild(head);
  const tbody = document.createElement("tbody");
  for (const row of rows) {
    const tr = document.createElement("tr");
    if (row.best) tr.className = "best";
    else if (row.count < MIN_BUCKET) tr.className = "few";
    for (const value of [
      row.best ? `★ ${row.label}` : row.label,
      String(row.count),
      formatNumber(row.medianImpressions),
      formatNumber(row.profileVisits),
      formatNumber(row.follows),
    ]) {
      const td = document.createElement("td");
      td.textContent = value;
      tr.appendChild(td);
    }
    tbody.appendChild(tr);
  }
  table.append(thead, tbody);
  return table;
}

async function renderInsights() {
  const [log, stored] = await Promise.all([loadReplyLog(), chrome.storage.local.get("watchlist")]);
  const insights = buildInsights(log);
  const { overall } = insights;
  const body = $("insightsBody");

  if (!overall.count) {
    $("insightsSummary").textContent =
      "No replies with X Analytics numbers yet. Reply on X for a few days, then import the Content export under Reply log.";
    body.replaceChildren();
    return;
  }

  $("insightsSummary").textContent =
    `${overall.count} replies with numbers: median ${formatNumber(overall.medianImpressions)} impressions, ` +
    `${formatNumber(overall.profileVisits)} profile visits and ${formatNumber(overall.follows)} follows in total.` +
    (overall.count < RELIABLE_AT
      ? ` With fewer than ${RELIABLE_AT} replies, treat these as hints, not rules.`
      : "");

  const watched = new Set(
    (Array.isArray(stored.watchlist) ? stored.watchlist : []).map((entry) => entry.handle.toLowerCase()),
  );
  const nodes = insights.dimensions.map((dimension) => insightTable(dimension.label, dimension.rows, "Bucket"));

  if (insights.authors.length) {
    const caption = document.createElement("h3");
    caption.className = "subhead";
    caption.textContent = "Authors your replies did best under";
    const hint = document.createElement("p");
    hint.className = "hint";
    hint.textContent =
      "Median impressions of your replies to them. Authors at 1.5× your usual median (2+ replies) get +10 on their posts.";
    const list = document.createElement("ul");
    list.className = "people";
    list.replaceChildren(
      ...insights.authors.map((author) => {
        const isWatched = watched.has(author.handle.toLowerCase());
        return personRow({
          handle: author.handle,
          name: author.name,
          stat: `${author.count} · ${formatNumber(author.medianImpressions)}${author.lift ? ` (${author.lift.toFixed(1)}×)` : ""}`,
          action: isWatched ? "Watching" : "Watch",
          onAction: isWatched ? () => {} : () => toggleFromOptions(author.handle, true),
        });
      }),
    );
    nodes.push(caption, hint, list);
  }
  body.replaceChildren(...nodes);
}

function initInsights() {
  if (location.hash === "#insights") $("insightsSection").open = true;
  $("insightsSection").addEventListener("toggle", () => {
    if ($("insightsSection").open) renderInsights();
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.replyLog && $("insightsSection").open) renderInsights();
  });
}

(async () => {
  try {
    renderScoreTable();
    initWatchlist();
    initInsights();
    if ($("watchSection").open) renderWatchlist();
    if ($("insightsSection").open) renderInsights();
    initReplyLog();
    settings = await loadSettings();
    examples = await loadExamples();
    renderExamples();
    fillTones();
    render();

    $("provider").addEventListener("change", () => {
      stashProviderFields();
      settings.provider = ensureProvider($("provider").value);
      renderProviderFields();
    });

    for (const id of ["apiKey", "model", "baseURL"]) {
      $(id).addEventListener("input", () => stashProviderFields());
    }

    $("tone").addEventListener("change", () => {
      $("customToneWrap").classList.toggle("hidden", $("tone").value !== "custom");
    });
    $("save").addEventListener("click", save);
    $("test").addEventListener("click", test);

    $("trainGenerate").addEventListener("click", generateSample);
    $("trainSave").addEventListener("click", saveExample);
    $("summarizeStyle").addEventListener("click", () => refreshStyle("Style rules updated ✓"));

    // Style notes and examples also change from X (edits captured there) and
    // from the worker; keep this page in sync so Save never writes stale notes.
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== "local") return;
      if (changes.settings) {
        const notes = changes.settings.newValue?.styleNotes || "";
        settings.styleNotes = notes;
        $("styleNotes").value = notes;
      }
      if (changes.examples && editingId === null) {
        examples = Array.isArray(changes.examples.newValue) ? changes.examples.newValue : [];
        renderExamples();
      }
    });
    $("trainCancel").addEventListener("click", () => {
      resetTrainForm();
      setTrainStatus("");
      renderExamples();
    });
  } catch (error) {
    setStatus(`Could not load settings: ${error?.message || String(error)}`, true);
  }
})();
