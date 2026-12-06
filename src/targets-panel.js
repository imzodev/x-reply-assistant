import { GOOD_TARGET_THRESHOLD } from "./scoring.js";

// The fresh-targets panel on X: a tab on the right edge of the page with a
// count of open targets, which opens a list of the best reply targets seen
// recently (see targets.js). The list itself lives in the service worker;
// this module only renders it and reports clicks.

function relativeAge(postedAt, now = Date.now()) {
  const minutes = Math.max(0, Math.round((now - postedAt) / 60_000));
  if (minutes < 60) return `${minutes} min`;
  const hours = minutes / 60;
  return `${hours < 10 ? hours.toFixed(1).replace(/\.0$/, "") : Math.round(hours)} h`;
}

function count(value) {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1).replace(/\.0$/, "")}K`;
  return String(value);
}

// X has its own light, dim, and dark themes independent of the OS setting;
// follow the page background.
function pageIsDark() {
  const match = getComputedStyle(document.body).backgroundColor.match(/\d+(\.\d+)?/g);
  if (!match) return window.matchMedia("(prefers-color-scheme: dark)").matches;
  const [r, g, b] = match.map(Number);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 128;
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// `actions`: { onReply(entry), onOpen(entry), onDismiss(entry), hasDraft(entry) }
export function createTargetsPanel(actions) {
  let targets = [];
  let open = false;

  const tab = element("button", "xra-tab");
  tab.type = "button";
  tab.setAttribute("aria-label", "Fresh reply targets");
  tab.setAttribute("aria-expanded", "false");
  const tabIcon = element("span", "xra-tab-icon", "🎯");
  const tabCount = element("span", "xra-tab-count", "0");
  tab.append(tabIcon, tabCount);

  const panel = element("section", "xra-panel");
  panel.setAttribute("aria-label", "Fresh reply targets");
  panel.hidden = true;

  const header = element("header", "xra-panel-header");
  const title = element("h2", "xra-panel-title", "Fresh targets");
  const close = element("button", "xra-panel-close", "×");
  close.type = "button";
  close.setAttribute("aria-label", "Close fresh targets");
  header.append(title, close);

  const hint = element("p", "xra-panel-hint");
  const list = element("ol", "xra-panel-list");
  panel.append(header, hint, list);

  function setOpen(value) {
    open = value;
    panel.hidden = !open;
    // The panel covers the tab; × closes it.
    tab.hidden = open;
    tab.setAttribute("aria-expanded", String(open));
    if (open) {
      render();
      close.focus();
    } else {
      tab.focus();
    }
  }

  tab.addEventListener("click", () => setOpen(!open));
  close.addEventListener("click", () => setOpen(false));
  document.addEventListener("keydown", (event) => {
    if (open && event.key === "Escape" && panel.contains(document.activeElement)) setOpen(false);
  });

  function button(label, className, onClick) {
    const node = element("button", className, label);
    node.type = "button";
    node.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      onClick();
    });
    return node;
  }

  function renderItem(entry, now) {
    const item = element("li", `xra-target${entry.replied ? " xra-target--replied" : ""}`);

    const top = element("div", "xra-target-top");
    const score = element("span", `xra-target-pill${entry.score >= GOOD_TARGET_THRESHOLD ? " xra-target-pill--good" : ""}`, String(entry.score));
    score.title = `Reply target score: ${entry.score}/100`;
    const author = element("span", "xra-target-author", entry.tweet?.handle || "");
    if (entry.watched) author.append(element("span", "xra-target-star", " ★"));
    const meta = element(
      "span",
      "xra-target-meta",
      [relativeAge(entry.postedAt, now), entry.speed, `${count(entry.replies)} ${entry.replies === 1 ? "reply" : "replies"}`]
        .filter(Boolean)
        .join(" · "),
    );
    top.append(score, author, meta);

    const text = element("p", "xra-target-text", entry.tweet?.text || entry.tweet?.quoted || "(media only)");
    const reasons = element("p", "xra-target-reasons", entry.reasons.join(", "));

    const row = element("div", "xra-target-actions");
    if (entry.replied) {
      row.append(element("span", "xra-target-done", "✓ Replied"));
    } else {
      const reply = button(actions.hasDraft(entry) ? "Reply ✨" : "Reply", "xra-target-reply", () => actions.onReply(entry));
      reply.title = actions.hasDraft(entry) ? "Open the post with its ready draft" : "Open the post and draft a reply";
      row.append(reply);
      if (actions.hasDraft(entry)) row.append(element("span", "xra-target-ready", "draft ready"));
    }
    row.append(
      button("Open", "xra-target-open", () => actions.onOpen(entry)),
      button("Dismiss", "xra-target-dismiss", () => actions.onDismiss(entry)),
    );

    item.append(top, text);
    if (entry.reasons.length) item.append(reasons);
    item.append(row);
    return item;
  }

  function render() {
    const now = Date.now();
    const openCount = targets.filter((entry) => !entry.replied).length;
    const watchedFresh = targets.some((entry) => entry.watched && !entry.replied && now - entry.postedAt < 3_600_000);
    tabCount.textContent = String(openCount);
    tab.classList.toggle("xra-tab--watched", watchedFresh);
    tab.classList.toggle("xra-tab--empty", openCount === 0);
    tab.title = watchedFresh
      ? "Fresh reply targets: a watched account posted recently"
      : `${openCount} fresh reply target${openCount === 1 ? "" : "s"}`;
    if (!open) return;

    const dark = pageIsDark();
    panel.classList.toggle("xra-panel--dark", dark);
    hint.textContent = targets.length
      ? "Good targets you scrolled past in the last two hours, best first."
      : "Nothing yet. Posts scoring 50+, and fresh posts from accounts you watch, show up here as you scroll.";
    list.replaceChildren(...targets.map((entry) => renderItem(entry, now)));
  }

  document.body.append(tab, panel);

  return {
    update(next) {
      targets = Array.isArray(next) ? next : [];
      render();
    },
    refresh: render,
    get targets() {
      return targets;
    },
  };
}
