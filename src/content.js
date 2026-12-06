import {
  SPARKLE,
  createGenerateControls,
  editorTextEquals,
  initToneMenu,
  isVisible,
  nextFrame,
  observeFeed,
  pasteIntoEditor,
  pasteText,
  selectEditorContents,
  setBusy,
  sleep,
  stopArticleNavigation,
  toast,
  waitFor,
  wrapWithRegenerateButton,
} from "./content-common.js";
import { GOOD_TARGET_THRESHOLD, scoreTarget } from "./scoring.js";
import { SAMPLE_MAX_AGE_HOURS, SAMPLE_MIN_AGE_MINUTES, handleKey } from "./authors.js";
import { QUEUE_MIN_SCORE, WATCHED_FRESH_HOURS } from "./targets.js";
import { createTargetsPanel } from "./targets-panel.js";

const SELECTORS = {
  article: 'article[data-testid="tweet"]',
  text: '[data-testid="tweetText"]',
  user: '[data-testid="User-Name"]',
  reply: '[data-testid="reply"]',
  photo: '[data-testid="tweetPhoto"] img',
  editor: '[data-testid="tweetTextarea_0"]',
  dialog: '[role="dialog"]',
};

initToneMenu();

/* ---------- post extraction ---------- */

// Timeline photos are served at a small size; ask for the "medium" variant
// so text inside screenshots stays legible for the vision model.
function photoUrl(src) {
  try {
    const url = new URL(src);
    if (url.hostname !== "pbs.twimg.com" || !url.pathname.startsWith("/media/")) return "";
    url.searchParams.set("name", "medium");
    return url.href;
  } catch {
    return "";
  }
}

function extractTweet(article) {
  const textElements = [...article.querySelectorAll(SELECTORS.text)];
  const text = textElements[0]?.innerText?.trim() || "";
  const quoted = textElements
    .slice(1)
    .map((element) => element.innerText.trim())
    .filter(Boolean)
    .join("\n---\n");

  let name = "";
  let handle = "";
  const userElement = article.querySelector(SELECTORS.user);
  if (userElement) {
    const spans = [...userElement.querySelectorAll("span")]
      .map((span) => span.textContent.trim())
      .filter(Boolean);
    handle = spans.find((value) => /^@[\w_]+$/.test(value)) || "";
    name = spans.find((value) => value !== "·" && !value.startsWith("@")) || "";
  }

  const photos = [...article.querySelectorAll(SELECTORS.photo)];
  const imageAlts = photos
    .map((image) => image.alt?.trim())
    .filter((alt) => alt && alt.toLowerCase() !== "image");
  const imageUrls = [...new Set(photos.map((image) => photoUrl(image.src)).filter(Boolean))].slice(0, 4);

  return { text, quoted, name, handle, imageAlts, imageUrls };
}

function hasContent(tweet) {
  return Boolean(tweet.text || tweet.quoted || tweet.imageAlts.length || tweet.imageUrls.length);
}

// Status ID from the tweet's permalink (the link wrapping its timestamp).
function tweetId(article) {
  const link = article.querySelector('a[href*="/status/"] time')?.closest("a");
  return link?.getAttribute("href")?.match(/\/status\/(\d+)/)?.[1] || "";
}

/* ---------- composer handling ---------- */

function resolveEditable(element) {
  if (!(element instanceof HTMLElement)) return null;
  if (element.getAttribute("contenteditable") === "true") return element;
  return element.querySelector('[contenteditable="true"]');
}

function getVisibleEditors() {
  const editors = [];
  for (const container of document.querySelectorAll(SELECTORS.editor)) {
    const editor = resolveEditable(container);
    if (editor && isVisible(editor) && !editors.includes(editor)) editors.push(editor);
  }
  return editors;
}

function findDialogEditor() {
  const dialogs = [...document.querySelectorAll(SELECTORS.dialog)].reverse();
  for (const dialog of dialogs) {
    if (!isVisible(dialog)) continue;
    const editor = resolveEditable(dialog.querySelector(SELECTORS.editor));
    if (editor && isVisible(editor)) return editor;
  }
  return null;
}

function findFocusedEditor() {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement)) return null;
  const editor = active.matches('[contenteditable="true"]')
    ? active
    : active.closest('[contenteditable="true"]');
  return editor && editor.closest(SELECTORS.editor) && isVisible(editor) ? editor : null;
}

function findCurrentEditor(fallback = null) {
  return (
    findDialogEditor() ||
    findFocusedEditor() ||
    (fallback && isVisible(fallback) ? fallback : null)
  );
}

async function openReplyComposer(article) {
  const replyButton = article.querySelector(SELECTORS.reply);
  if (!replyButton) throw new Error("Couldn't find the reply button on this post.");

  const existingEditors = new Set(getVisibleEditors());
  replyButton.click();

  const editor = await waitForReplyEditor(existingEditors);
  if (!editor) throw new Error("The reply box didn't open. Try again.");
  return editor;
}

// Wait for the composer that X opens after its reply button is clicked.
function waitForReplyEditor(existingEditors) {
  return waitFor(() => {
    const dialogEditor = findDialogEditor();
    if (dialogEditor) return dialogEditor;

    const focusedEditor = findFocusedEditor();
    if (focusedEditor) return focusedEditor;

    return getVisibleEditors().find((candidate) => !existingEditors.has(candidate)) || null;
  });
}

function randomBetween(min, max) {
  return min + Math.random() * (max - min);
}

function isPunctuation(char) {
  return char === "." || char === "," || char === "!" ||
    char === "?" || char === ";" || char === ":" || char === "\n";
}

// Editor text with whitespace collapsed, for comparing against what was typed.
function normalizedText(value) {
  return value.replace(/\u200b/g, "").replace(/\s+/g, " ").trim();
}

// Typewriter-style insertion. X's anti-spam system flags replies where the
// text appears all at once as "looks automated", so we simulate human typing
// instead: small chunks (1–3 chars) with variable delays, and longer pauses
// at word/punctuation boundaries.
//
// Each chunk goes in as a small synthetic paste, the one input path Draft.js
// handles cleanly (synthetic `beforeinput` is ignored and `execCommand`
// inserts text twice). After every chunk the editor must match exactly what
// has been typed so far; otherwise this returns false and the caller replaces
// everything with a single paste.
async function typeIntoEditor(editor, text) {
  editor.focus();
  await nextFrame();

  // The first chunk replaces any existing text (e.g. on regenerate).
  selectEditorContents(editor);

  let typed = "";
  let index = 0;
  while (index < text.length) {
    if (!editor.isConnected) return false;

    const roll = Math.random();
    const chunkSize = roll < 0.2 ? 1 : roll < 0.7 ? 2 : 3;
    const chunk = text.slice(index, index + chunkSize);
    index += chunkSize;
    typed += chunk;

    pasteText(editor, chunk);
    await nextFrame();
    const actual = editor.innerText || editor.textContent || "";
    if (normalizedText(actual) !== normalizedText(typed)) return false;

    // Fast typing between chunks, a short pause between words, and a longer
    // one after punctuation.
    const last = chunk[chunk.length - 1];
    const delay = isPunctuation(last)
      ? randomBetween(60, 130)
      : last === " "
        ? randomBetween(25, 60)
        : randomBetween(12, 40);
    await sleep(delay);
  }

  // Let Draft.js flush the final render before we return.
  await nextFrame();
  await nextFrame();
  return true;
}

async function insertIntoEditor(editor, text) {
  if (!editor || !isVisible(editor)) {
    throw new Error("The reply box was closed before the draft was ready.");
  }

  const typed = await typeIntoEditor(editor, text);
  if (typed && editorTextEquals(editor, text)) return;

  // The editor ignored the typed input or ended up with different text:
  // replace everything with a single paste as a last resort.
  await pasteIntoEditor(editor, text);
}

/* ---------- reply generation ---------- */

async function requestDraft(tweet, tone = null) {
  const response = await chrome.runtime.sendMessage({
    type: "GENERATE_REPLY",
    platform: "x",
    tweet,
    tone,
  });
  if (!response?.ok) {
    throw new Error(response?.error || "Reply generation failed.");
  }
  return response.text;
}

async function handleGenerate(article, button, toneOverride) {
  if (button.dataset.busy === "1") return;

  const tweet = extractTweet(article);
  if (!hasContent(tweet)) {
    toast("Couldn't read this post's content.");
    return;
  }

  setBusy(button, true, SPARKLE);

  try {
    // Opening the native composer and requesting a draft can happen together.
    // The default tone reuses a background draft when one exists.
    const [originalEditor, text] = await Promise.all([
      openReplyComposer(article),
      toneOverride ? requestDraft(tweet, toneOverride) : getDraft(article, tweet),
    ]);

    await sleep(120);
    const editor = findCurrentEditor(originalEditor);
    await insertIntoEditor(editor, text);
    trackDraft(editor, article, text, toneOverride);
    injectRegenerateButton(editor, article, toneOverride);
    toast("Reply drafted ✨ — review it, then press Reply.", false);
  } catch (error) {
    toast(error?.message || String(error));
  } finally {
    setBusy(button, false, SPARKLE);
  }
}

/* ---------- regenerate button (injected into the reply dialog) ---------- */

// X renders the reply dialog itself, so the regenerate control has to live
// inside X's DOM. We anchor it directly to the left of the Reply (submit)
// button (see `wrapWithRegenerateButton`). The button is only ever added on
// a successful `insertIntoEditor` — failures never produce one.

function injectRegenerateButton(editor, article, toneOverride) {
  if (!editor) return;

  // Walk up from the editor (which is always inside the composer) and find
  // the composer submit button by its visible text. Searching the whole
  // dialog by testid can match buttons inside the original tweet or a
  // quoted tweet rendered at the top of the dialog — those would put the
  // regen button in the wrong place.
  const replyButton = findComposerReplyButton(editor);
  if (!replyButton) return;
  // Some layouts ship a submit button without X's test ID; mark it so the
  // submit listener still sees it.
  replyButton.dataset.xraSubmit = "1";

  wrapWithRegenerateButton(replyButton, (button) =>
    regenerateReply({ article, editor, button, toneOverride }),
  );
}

// Find the composer submit button inside the reply dialog. The Reply button
// lives in the composer's *footer*, which is a sibling of the editor's
// subtree — so we can't walk up from the editor to find it. Instead we
// search the whole dialog, but with two layers of filtering to make sure
// we grab the actual submit button and not something else (e.g., a button
// inside the original tweet being replied to, or an "unverified reply"
// button on a quoted tweet).
//
// Layer 1: known testids inside the dialog. These are stable enough across
// X layouts to use as the primary signal.
// Layer 2: text matching ("reply" / "tweet" / "post" / "send") as a sanity
// check on whatever the testid query returns.
// Layer 3: scan all buttons in the dialog for a matching text label.
function findComposerReplyButton(editor) {
  const dialog = editor.closest(SELECTORS.dialog);
  if (!dialog) return null;

  const isSubmitLabel = (btn) => {
    if (!btn) return false;
    if (btn.classList.contains("xra-regen")) return false;
    if (btn.closest(".xra-regen-wrap")) return false;
    const text = (btn.textContent || "").trim().toLowerCase();
    return text === "reply" || text === "tweet" || text === "post" || text === "send";
  };

  // Layer 1+2: testid candidates whose text is a submit label.
  const testidCandidates = [
    dialog.querySelector('[data-testid="tweetButtonInlineCompose"]'),
    dialog.querySelector('[data-testid="tweetButton"]'),
  ];
  for (const btn of testidCandidates) {
    if (isSubmitLabel(btn)) return btn;
  }

  // Layer 3: scan all buttons in the dialog.
  const allButtons = dialog.querySelectorAll('button, [role="button"]');
  for (const btn of allButtons) {
    if (isSubmitLabel(btn)) return btn;
  }

  // Last resort: take the first testid candidate even if its text doesn't
  // match (X sometimes ships icon-only submit buttons with no text).
  for (const btn of testidCandidates) {
    if (btn && !btn.classList.contains("xra-regen")) return btn;
  }

  return null;
}

async function regenerateReply({ article, editor, button, toneOverride }) {
  if (button.dataset.busy === "1") return;

  const tweet = extractTweet(article);
  if (!hasContent(tweet)) {
    toast("Couldn't read this post's content.");
    return;
  }

  const originalHtml = button.innerHTML;
  setBusy(button, true, originalHtml);

  try {
    const text = await requestDraft(tweet, toneOverride || null);
    if (!toneOverride) setDraft(article, text);

    if (!editor.isConnected || !isVisible(editor)) {
      throw new Error("The reply box was closed before regeneration finished.");
    }

    await insertIntoEditor(editor, text);
    trackDraft(editor, article, text, toneOverride);
  } catch (error) {
    toast(error?.message || String(error));
  } finally {
    setBusy(button, false, originalHtml);
  }
}

/* ---------- reply log and learning from edits ---------- */

// Every reply or post sent from X is added to the reply log (see "Reply log"
// in the settings) with a snapshot of the post it answered, so it can later
// be matched to its X Analytics numbers. When the user edits an AI draft
// before posting, the post, the draft, and the posted text are also saved as
// a training example (see "Train your voice"). Unedited drafts are not saved
// as examples: they only show the AI's style.

// editor -> { target, post, sample, tone }. `sample` is set once a draft was
// typed into that editor.
const composerContext = new WeakMap();

// What the target post looked like when the user replied to it.
function snapshotTarget(article) {
  const post = readPost(article);
  const { tweet, id, metrics, ageHours } = post;
  return {
    id,
    url: postUrl(tweet, id),
    handle: tweet.handle,
    name: tweet.name,
    text: tweet.text || tweet.quoted,
    postedAt: article.querySelector("time")?.getAttribute("datetime") || "",
    ageMinutes: ageHours === null ? null : Math.round(ageHours * 60),
    likes: metrics.likes,
    replies: metrics.replies,
    reposts: metrics.retweets,
    views: metrics.views,
    hasImage: tweet.imageUrls.length > 0,
    score: post.score,
    reasons: post.reasons,
  };
}

function postUrl(tweet, id) {
  return id && tweet.handle ? `https://x.com/${tweet.handle.slice(1)}/status/${id}` : "";
}

function trackDraft(editor, article, text, tone) {
  const context = composerContext.get(editor);
  const tweet = extractTweet(article);
  composerContext.set(editor, {
    target: context?.target || snapshotTarget(article),
    post: tweet.text || tweet.quoted,
    sample: text,
    tone: tone || "default",
  });
}

// The inline composer under the open post on a /status/ page replies to that
// post. Any other composer without a remembered target is a new post.
function inlineReplyTarget(editor) {
  if (editor.closest(SELECTORS.dialog)) return null;
  const id = location.pathname.match(/\/status\/(\d+)/)?.[1];
  if (!id) return null;
  const article = [...document.querySelectorAll(SELECTORS.article)].find(
    (candidate) => tweetId(candidate) === id,
  );
  return article ? snapshotTarget(article) : null;
}

const lastSubmit = new WeakMap(); // editor -> { text, at }, to ignore double sends

function handleSubmit(editor) {
  const text = (editor.innerText || editor.textContent || "").replace(/​/g, "").trim();
  if (!text) return;

  const key = normalizedText(text);
  const previous = lastSubmit.get(editor);
  if (previous && previous.text === key && Date.now() - previous.at < 5_000) return;
  lastSubmit.set(editor, { text: key, at: Date.now() });

  const context = composerContext.get(editor);
  composerContext.delete(editor);
  const target = context?.target || inlineReplyTarget(editor);
  const edited = Boolean(context?.sample) && key !== normalizedText(context.sample);
  if (target?.id) markReplied(target.id);

  chrome.runtime
    .sendMessage({
      type: "LOG_REPLY",
      entry: {
        postedAt: Date.now(),
        kind: target ? "reply" : "post",
        text,
        target,
        draft: context?.sample ? { text: context.sample, tone: context.tone } : null,
        edited,
      },
    })
    .catch((error) => console.warn("[X Reply Assistant]", error));

  if (!edited || !context.post) return;
  chrome.runtime
    .sendMessage({ type: "SAVE_EXAMPLE", platform: "x", post: context.post, sample: context.sample, reply: text })
    .then((response) => {
      if (response?.ok) toast("Saved your edit ✍️ Updating your style rules…", false);
    })
    .catch((error) => console.warn("[X Reply Assistant]", error));
}

const SUBMIT_BUTTON = '[data-testid="tweetButton"], [data-testid="tweetButtonInline"], [data-xra-submit="1"]';

// The composer a submit button belongs to: the dialog's editor, or for inline
// composers the nearest ancestor that contains one.
function editorForSubmit(button) {
  const dialog = button.closest(SELECTORS.dialog);
  if (dialog) return resolveEditable(dialog.querySelector(SELECTORS.editor));
  let node = button.parentElement;
  for (let depth = 0; node && depth < 15; depth++, node = node.parentElement) {
    const container = node.querySelector(SELECTORS.editor);
    if (container) return resolveEditable(container);
  }
  return null;
}

// Read the editor before X clears it: capture-phase listeners on the document
// run before X's own handlers for the submit button and Ctrl/Cmd+Enter.
document.addEventListener("click", (event) => {
  if (!event.isTrusted || !(event.target instanceof Element)) return;
  const button = event.target.closest(SUBMIT_BUTTON);
  if (!button || button.disabled || button.getAttribute("aria-disabled") === "true") return;
  const editor = editorForSubmit(button);
  if (editor) handleSubmit(editor);
}, true);

document.addEventListener("keydown", (event) => {
  if (!event.isTrusted || event.key !== "Enter" || !(event.ctrlKey || event.metaKey)) return;
  if (!(event.target instanceof Element)) return;
  const editor = resolveEditable(event.target.closest(SELECTORS.editor));
  if (editor) handleSubmit(editor);
}, true);

/* ---------- background drafts ---------- */

// Good reply targets get a default-tone draft while the user scrolls past
// them, so the reply box can be filled as soon as it opens. Drafts are keyed
// by status ID because X recycles article nodes in its virtualized timeline.

const MAX_DRAFTS = 50;
const DWELL_MS = 1_000;

const drafts = new Map(); // status ID -> { promise, text }
const dwellTimers = new Map(); // article -> timeout ID
let autoDraft = false;

// Return the default-tone draft for a tweet, requesting one unless it is
// already cached or in flight. Failed requests are dropped so they can retry.
function getDraft(article, tweet = extractTweet(article)) {
  const id = tweetId(article);
  if (!id) return requestDraft(tweet);
  return getDraftById(id, tweet);
}

function getDraftById(id, tweet) {
  const cached = drafts.get(id);
  if (cached) return cached.promise;

  // A draft made in another tab (or before a reload) for a queued target.
  const queued = targetsPanel?.targets.find((entry) => entry.id === id)?.draft;
  if (queued) {
    setDraftById(id, queued);
    return drafts.get(id).promise;
  }

  const entry = { promise: requestDraft(tweet), text: "" };
  entry.promise.then(
    (text) => {
      entry.text = text;
      markDraftReady(id);
    },
    () => {
      if (drafts.get(id) === entry) drafts.delete(id);
    },
  );
  drafts.set(id, entry);
  if (drafts.size > MAX_DRAFTS) drafts.delete(drafts.keys().next().value);
  return entry.promise;
}

function setDraft(article, text) {
  const id = tweetId(article);
  if (id) {
    setDraftById(id, text);
    shareDraft(id, text);
  }
}

function setDraftById(id, text) {
  drafts.set(id, { promise: Promise.resolve(text), text });
}

function markDraftReady(id) {
  for (const article of document.querySelectorAll(SELECTORS.article)) {
    if (tweetId(article) === id) {
      article.querySelector(".xra-wrap")?.classList.add("xra-wrap--draft-ready");
    }
  }
  shareDraft(id, drafts.get(id)?.text);
}

function prefetchDraft(article) {
  if (!autoDraft || !article.isConnected) return;
  if (readPost(article).score < GOOD_TARGET_THRESHOLD) return;
  const tweet = extractTweet(article);
  if (!hasContent(tweet)) return;
  getDraft(article, tweet).catch((error) => console.warn("[X Reply Assistant]", error));
}

// A tweet counts as "seen" once half of it, or half the viewport for tall
// tweets, has been on screen for DWELL_MS. Fast scrolling never triggers it.
const dwellObserver = new IntersectionObserver((entries) => {
  for (const entry of entries) {
    const article = entry.target;
    const seen =
      entry.isIntersecting &&
      (entry.intersectionRatio >= 0.5 || entry.intersectionRect.height >= window.innerHeight / 2);

    if (!seen) {
      clearTimeout(dwellTimers.get(article));
      dwellTimers.delete(article);
      continue;
    }
    if (dwellTimers.has(article)) continue;

    dwellTimers.set(article, setTimeout(() => {
      dwellTimers.delete(article);
      prefetchDraft(article);
    }, DWELL_MS));
  }
}, { threshold: [0, 0.25, 0.5] });

async function loadAutoDraft() {
  try {
    const response = await chrome.runtime.sendMessage({ type: "GET_PUBLIC_SETTINGS" });
    autoDraft = Boolean(response?.ok && response.autoDraft);
  } catch {
    autoDraft = false;
  }
}

loadAutoDraft();
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.settings) loadAutoDraft();
});

/* ---------- filling X's own reply box ---------- */

// When the user clicks X's native reply button, remember which post the
// composer X opens belongs to (for the reply log). On a tweet with a
// background draft (or a good target while auto-drafting is on), also type the
// draft into it. Capture phase, so the open editors can be recorded before X
// reacts; the event itself is left alone. Synthetic clicks (from ✨) are
// ignored because `handleGenerate` fills the box itself.
document.addEventListener("click", (event) => {
  if (!event.isTrusted || !(event.target instanceof Element)) return;
  const article = event.target.closest(SELECTORS.reply)?.closest(SELECTORS.article);
  if (!article) return;

  const existingEditors = new Set(getVisibleEditors());
  const tweet = extractTweet(article);
  const context = { target: snapshotTarget(article), post: tweet.text || tweet.quoted };
  waitForReplyEditor(existingEditors)
    .then((editor) => {
      if (editor && !composerContext.has(editor)) composerContext.set(editor, context);
    })
    .catch(() => {});

  const id = tweetId(article);
  if (!id) return;
  const queuedDraft = targetsPanel?.targets.some((entry) => entry.id === id && entry.draft);
  if (!drafts.has(id) && !queuedDraft) {
    if (!autoDraft || readPost(article).score < GOOD_TARGET_THRESHOLD) return;
    if (!hasContent(extractTweet(article))) return;
  }
  fillNativeReply(article, id, existingEditors);
}, true);

async function fillNativeReply(article, id, existingEditors) {
  const draftReady = Boolean(drafts.get(id)?.text);
  const draft = getDraft(article);

  try {
    const openedEditor = await waitForReplyEditor(existingEditors);
    if (!openedEditor) return;
    await sleep(120);
    const editor = findCurrentEditor(openedEditor);
    if (!editor) return;

    if (!draftReady) toast("Drafting a reply…", false);
    const text = await draft;

    // Leave the box alone if it was closed or the user started typing.
    if (!editor.isConnected || !isVisible(editor) || !editorTextEquals(editor, "")) return;
    await insertIntoEditor(editor, text);
    trackDraft(editor, article, text, null);
    injectRegenerateButton(editor, article, null);
  } catch (error) {
    toast(error?.message || String(error));
  }
}

/* ---------- reply target scoring ---------- */

// Every tweet shows a 0–100 score chip (see scoring.js for the points);
// tweets that clear GOOD_TARGET_THRESHOLD are highlighted (filled purple
// chip, glowing generate button) and pre-drafted while auto-drafting is on.
// Scores are recomputed every REPORT_MS for the posts on the page, so they
// follow the views as they come in.

// Author profiles from the service worker: "@handle" -> { typicalRate,
// samples, watched, replyLift, replyCount }, plus the watchlist.
let authorProfiles = {};
const watched = new Set();

function authorFor(key) {
  if (!key) return null;
  const profile = authorProfiles[key];
  const isWatched = watched.has(key);
  return profile || isWatched ? { ...profile, watched: isWatched } : null;
}

const NO_SCORE = { score: 0, reasons: [], speed: "", rate: null };

// Everything the score chip, the queue, and the reply log need from a post.
function readPost(article) {
  const tweet = extractTweet(article);
  const id = tweetId(article);
  const metrics = readEngagement(article);
  const ageHours = tweetAgeHours(article);
  const key = handleKey(tweet.handle);
  const own = isOwnPost(key);
  const promoted = isPromoted(article);
  const excluded = own || promoted || !hasTweetText(article);
  const author = authorFor(key);
  const result = excluded ? NO_SCORE : scoreTarget({ text: tweet.text, metrics, ageHours, author });
  return { tweet, id, metrics, ageHours, key, own, promoted, excluded, watched: Boolean(author?.watched), ...result };
}

function readEngagement(article) {
  const m = { likes: 0, replies: 0, retweets: 0, views: 0 };
  const replyBtn = article.querySelector('[data-testid="reply"]');
  const retweetBtn = article.querySelector('[data-testid="retweet"]');
  const likeBtn = article.querySelector('[data-testid="like"]');
  if (replyBtn) m.replies = parseCount(replyBtn.textContent || replyBtn.getAttribute("aria-label") || "");
  if (retweetBtn) m.retweets = parseCount(retweetBtn.textContent || retweetBtn.getAttribute("aria-label") || "");
  if (likeBtn) m.likes = parseCount(likeBtn.textContent || likeBtn.getAttribute("aria-label") || "");
  const viewEl = article.querySelector('a[href*="/analytics"]') || article.querySelector('[data-testid="viewCount"]');
  if (viewEl) m.views = parseCount(viewEl.textContent || viewEl.getAttribute("aria-label") || "");
  return m;
}

function parseCount(str) {
  if (!str) return 0;
  const cleaned = String(str).replace(/,/g, "");
  const match = cleaned.match(/(\d+(?:\.\d+)?)\s*([KkMmBb])?/);
  if (!match) return 0;
  let num = parseFloat(match[1]);
  const suffix = (match[2] || "").toUpperCase();
  if (suffix === "K") num *= 1_000;
  else if (suffix === "M") num *= 1_000_000;
  else if (suffix === "B") num *= 1_000_000_000;
  return Math.round(num);
}

function tweetAgeHours(article) {
  const timeEl = article.querySelector("time");
  if (!timeEl) return null;
  const t = timeEl.getAttribute("datetime");
  if (!t) return null;
  const ms = Date.now() - new Date(t).getTime();
  if (isNaN(ms)) return null;
  return ms / 3_600_000;
}

function hasTweetText(article) {
  return !!article.querySelector(SELECTORS.text);
}

// "Promoted" / "Ad" slots are never reply targets.
function isPromoted(article) {
  return Boolean(article.querySelector('[data-testid="placementTracking"]'));
}

// The signed-in account's handle, from the Profile link in X's side nav.
let ownHandle = "";
function isOwnPost(key) {
  if (!ownHandle) {
    const href = document.querySelector('a[data-testid="AppTabBar_Profile_Link"]')?.getAttribute("href") || "";
    ownHandle = handleKey(`@${href.replace(/^\//, "")}`);
  }
  return Boolean(ownHandle && key === ownHandle);
}

/* ---------- author memory and watchlist ---------- */

// Profiles are refreshed every PROFILES_MS and when the tab comes back into
// view, so watchlist changes made on the options page show up.
const PROFILES_MS = 120_000;

async function loadAuthorProfiles() {
  try {
    const response = await chrome.runtime.sendMessage({ type: "GET_AUTHOR_PROFILES" });
    if (!response?.ok) return;
    authorProfiles = response.profiles || {};
    watched.clear();
    for (const entry of response.watchlist || []) {
      const key = handleKey(entry.handle);
      if (key) watched.add(key);
    }
    rescoreAll();
  } catch {
    // The extension was reloaded; this page's script is orphaned.
  }
}

async function toggleWatch(handle) {
  const key = handleKey(handle);
  if (!key) return;
  const nowWatched = !watched.has(key);
  if (nowWatched) watched.add(key);
  else watched.delete(key);
  rescoreAll();

  try {
    const response = await chrome.runtime.sendMessage({ type: "SET_WATCH", handle, watched: nowWatched });
    if (!response?.ok) throw new Error(response?.error || "Couldn't update the watchlist.");
    toast(
      nowWatched
        ? `★ Watching ${handle}. Their posts get +10, and fresh ones go to your targets panel.`
        : `Stopped watching ${handle}.`,
      false,
    );
    loadAuthorProfiles();
  } catch (error) {
    if (nowWatched) watched.delete(key);
    else watched.add(key);
    rescoreAll();
    toast(error?.message || String(error));
  }
}

// ☆ after the author's name. Always visible (filled) for watched accounts;
// otherwise only while the pointer is over the post.
function renderStar(article, post) {
  const user = article.querySelector(SELECTORS.user);
  let star = user?.querySelector(".xra-star");
  if (!user || !post.key || post.own || post.promoted) {
    star?.remove();
    return;
  }
  if (!star) {
    star = document.createElement("button");
    star.type = "button";
    star.className = "xra-star";
    star.addEventListener("click", (event) => {
      stopArticleNavigation(event);
      toggleWatch(star.dataset.handle);
    });
    user.appendChild(star);
  }
  star.dataset.handle = post.tweet.handle;
  star.textContent = post.watched ? "★" : "☆";
  star.classList.toggle("xra-star--on", post.watched);
  star.setAttribute("aria-pressed", String(post.watched));
  const label = post.watched ? `Stop watching ${post.tweet.handle}` : `Watch ${post.tweet.handle}`;
  star.setAttribute("aria-label", label);
  star.title = post.watched
    ? `${label}`
    : `${label}: their posts get +10 and fresh ones go to your targets panel`;
}

/* ---------- score chip and highlight ---------- */

// Create or update the score chip, the good-target highlight on ✨, and the
// watch star for one tweet. Safe to call repeatedly; X also reuses article
// nodes for different tweets, which this picks up.
function renderScore(article, post = readPost(article)) {
  const { score, reasons, speed } = post;
  const isGood = score >= GOOD_TARGET_THRESHOLD;
  article.dataset.xraTargetScore = String(score);

  let chip = article.querySelector(".xra-target-score");
  if (!chip) {
    chip = document.createElement("span");
    chip.className = "xra-target-score";
    // Prefer the action group (the row of reply/retweet/like buttons), to
    // the left of our generate wrapper when both exist. Without an action
    // group the chip's CSS positions it in the tweet's top-right corner.
    const actionGroup = article.querySelector('[role="group"]');
    const wrapper = article.querySelector(".xra-wrap");
    if (actionGroup && wrapper?.parentElement === actionGroup) actionGroup.insertBefore(chip, wrapper);
    else if (actionGroup) actionGroup.appendChild(chip);
    else article.appendChild(chip);
  }
  chip.textContent = String(score);
  chip.classList.toggle("xra-target-score--good", isGood);
  chip.setAttribute("data-xra-score", String(score));
  chip.setAttribute("aria-label", `Reply target score: ${score} out of 100`);
  const details = [...reasons, speed].filter(Boolean).join(", ");
  chip.title = isGood
    ? `Good reply target — ${details || "worth a reply"} (${score}/100)`
    : `Reply target score: ${score}/100${details ? ` — ${details}` : ""}`;

  const wrapper = article.querySelector(".xra-wrap");
  if (wrapper) {
    wrapper.classList.toggle("xra-wrap--good-target", isGood);
    wrapper.classList.toggle("xra-wrap--draft-ready", Boolean(drafts.get(post.id)?.text));
    const button = wrapper.querySelector(".xra-btn");
    if (button && button.dataset.busy !== "1") {
      button.title = isGood ? `Good reply target (${score}/100) — click to draft a reply` : "Generate AI reply";
    }
  }

  renderStar(article, post);
  collect(post);
}

function rescoreAll() {
  for (const article of document.querySelectorAll(`${SELECTORS.article}[data-xra-scored="1"]`)) {
    renderScore(article);
  }
}

/* ---------- reports to the worker: author speeds and fresh targets ---------- */

// Sightings feed the author memory; targets feed the panel's queue. Both are
// batched and sent every REPORT_MS.
const REPORT_MS = 10_000;
const RESAMPLE_MS = 5 * 60_000; // one speed sample per post per 5 minutes
const pendingSightings = new Map(); // status ID -> sighting
const pendingTargets = new Map(); // status ID -> target
const sampledAt = new Map(); // status ID -> last sample time

function collect(post) {
  if (!post.id || post.excluded) return;
  const now = Date.now();

  const ageMinutes = post.ageHours === null ? null : post.ageHours * 60;
  if (
    post.key &&
    post.metrics.views > 0 &&
    ageMinutes !== null &&
    ageMinutes >= SAMPLE_MIN_AGE_MINUTES &&
    post.ageHours < SAMPLE_MAX_AGE_HOURS &&
    now - (sampledAt.get(post.id) || 0) > RESAMPLE_MS
  ) {
    if (sampledAt.size > 5_000) sampledAt.clear();
    sampledAt.set(post.id, now);
    pendingSightings.set(post.id, {
      handle: post.tweet.handle,
      name: post.tweet.name,
      id: post.id,
      rate: post.metrics.views / ageMinutes,
    });
  }

  const freshWatched = post.watched && post.ageHours !== null && post.ageHours < WATCHED_FRESH_HOURS;
  if (post.ageHours !== null && (post.score >= QUEUE_MIN_SCORE || freshWatched) && hasContent(post.tweet)) {
    pendingTargets.set(post.id, {
      id: post.id,
      url: postUrl(post.tweet, post.id),
      postedAt: now - post.ageHours * 3_600_000,
      views: post.metrics.views,
      likes: post.metrics.likes,
      replies: post.metrics.replies,
      score: post.score,
      reasons: post.reasons,
      speed: post.speed,
      watched: post.watched,
      tweet: post.tweet,
    });
  }
}

async function sendReport() {
  const sightings = [...pendingSightings.values()];
  const targets = [...pendingTargets.values()];
  pendingSightings.clear();
  pendingTargets.clear();
  try {
    const response = await chrome.runtime.sendMessage({ type: "TARGETS_REPORT", sightings, targets });
    if (response?.ok) targetsPanel.update(response.targets);
  } catch {
    // The extension was reloaded; this page's script is orphaned.
  }
}

async function updateTarget(id, patch) {
  try {
    const response = await chrome.runtime.sendMessage({ type: "TARGET_UPDATE", id, patch });
    if (response?.ok) targetsPanel.update(response.targets);
  } catch {
    // Orphaned script after an extension reload.
  }
}

// Keep a finished draft with its queued target, so other tabs (and this one
// after a reload) can use it.
function shareDraft(id, text) {
  if (!text || !targetsPanel?.targets.some((entry) => entry.id === id && entry.draft !== text)) return;
  updateTarget(id, { draft: text });
}

function markReplied(id) {
  if (targetsPanel?.targets.some((entry) => entry.id === id)) updateTarget(id, { replied: true });
}

setInterval(() => {
  if (document.hidden) return;
  rescoreAll();
  sendReport();
}, REPORT_MS);

/* ---------- fresh targets panel ---------- */

const REPLY_HASH = "#xra-reply";

function findArticle(id) {
  return [...document.querySelectorAll(SELECTORS.article)].find((article) => tweetId(article) === id) || null;
}

function flash(article) {
  article.classList.remove("xra-flash");
  void article.offsetWidth;
  article.classList.add("xra-flash");
  setTimeout(() => article.classList.remove("xra-flash"), 1_600);
}

// Posts still on the page are scrolled to. Anything else opens in a new tab
// so the timeline (and its scroll position) stays put; with `reply`, that
// tab drafts the reply as soon as the post loads (see REPLY_HASH below).
async function openTarget(entry, { reply }) {
  const article = findArticle(entry.id);
  if (!article) {
    if (!entry.url) {
      toast("Couldn't find a link to that post.");
      return;
    }
    window.open(`${entry.url}${reply ? REPLY_HASH : ""}`, "_blank", "noopener");
    return;
  }
  article.scrollIntoView({ block: "center", behavior: "smooth" });
  flash(article);
  if (reply) {
    await sleep(400);
    replyTo(article);
  }
}

function replyTo(article) {
  const button = article.querySelector(".xra-btn");
  if (button) handleGenerate(article, button, null);
  else toast("Couldn't find the ✨ button on that post.");
}

const targetsPanel = createTargetsPanel({
  hasDraft: (entry) => Boolean(entry.draft || drafts.get(entry.id)?.text),
  onReply: (entry) => openTarget(entry, { reply: true }),
  onOpen: (entry) => openTarget(entry, { reply: false }),
  onDismiss: (entry) => updateTarget(entry.id, { dismissed: true }),
});

// Opened from the panel's Reply button in another tab: wait for the post,
// then draft into its reply box.
async function resumeReplyFromPanel() {
  if (location.hash !== REPLY_HASH) return;
  history.replaceState(history.state, "", location.pathname + location.search);
  const id = location.pathname.match(/\/status\/(\d+)/)?.[1];
  if (!id) return;
  await sendReport(); // loads the queue, which may hold a ready draft
  const article = await waitFor(() => {
    const found = findArticle(id);
    return found?.querySelector(".xra-btn") ? found : null;
  }, 15_000, 250);
  if (article) replyTo(article);
  else toast("The post didn't load in time. Click ✨ on it to draft a reply.");
}

/* ---------- action-bar injection ---------- */

// Runs on every article not yet marked injected. Articles that render before
// their action row stay unmarked, so they're revisited until ✨ can be added;
// the score is only read once here (rescoreAll keeps it current).
function injectButton(article) {
  if (article.dataset.xraScored !== "1") {
    dwellObserver.observe(article);
    article.dataset.xraScored = "1";
    renderScore(article);
  }

  if (article.querySelector(".xra-wrap")) {
    article.dataset.xraInjected = "1";
    return;
  }
  const replyButton = article.querySelector(SELECTORS.reply);
  const actionGroup = replyButton?.closest('[role="group"]');
  if (!actionGroup || !article.contains(actionGroup)) return;

  const { wrapper } = createGenerateControls({
    onGenerate: (button, toneId) => handleGenerate(article, button, toneId),
  });
  actionGroup.appendChild(wrapper);
  article.dataset.xraInjected = "1";
  renderScore(article); // applies the highlight to the new ✨ button
}

observeFeed(SELECTORS.article, injectButton);
loadAuthorProfiles();
setInterval(() => {
  if (!document.hidden) loadAuthorProfiles();
}, PROFILES_MS);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) loadAuthorProfiles();
});
setTimeout(sendReport, 1_500);
resumeReplyFromPanel();
