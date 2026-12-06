# X Reply Assistant

A Manifest V3 Chrome extension that adds a ✨ button to posts on X and LinkedIn. It generates a reply (or LinkedIn comment) draft with an OpenAI-compatible chat API and places it in the site's reply or comment box. It never submits the reply. An Android app for the X app is described under [Android app](#android-app).

LinkedIn drafts use their own prompt (specific, no empty praise, answers the post's closing question, includes the keyword on "comment KEYWORD" posts) and their own max length setting.

## Requirements

- Google Chrome 110 or newer
- Node.js 18 or newer
- An API key for OpenAI, DeepSeek, or MiniMax

## Build

From this directory:

```text
npm install
npm run build
```

The ready-to-load extension is created in `dist/`.

For development, use:

```text
npm run dev
```

The JavaScript bundle is watched. Reload the unpacked extension in `chrome://extensions` after changes to the manifest or standalone HTML/CSS files.

## Install in Chrome

1. Open `chrome://extensions`.
2. Enable **Developer mode**.
3. Select **Load unpacked**.
4. Choose the `dist/` directory.
5. Open the extension popup, choose a provider, enter its API key, and click **Save**.
6. Use **Test connection** before visiting X.

On X, open a post's action bar and click ✨ to draft a reply. Use the small arrow to choose a one-off tone. Review and edit the draft, then click X's own **Reply** button.

Posts with a purple score chip (60+) that stay on screen for about a second are drafted in the background. Clicking X's own Reply button (or ✨) on one of them types the ready draft straight into the reply box, with ↻ next to Reply to regenerate. Turn this off with **Pre-draft replies for good targets while scrolling** in the settings.

## Fresh targets panel

The 🎯 tab on the right edge of X opens a list of the best reply targets you've scrolled past: posts scoring 50+, and posts from watched accounts under an hour old. They're sorted by score, with each post's age, speed, and reply count. **Reply** scrolls to the post and types its draft into the reply box. If the post is no longer on the page, it opens in a new tab and drafts there. **Dismiss** hides a target, and targets you reply to are marked ✓. The list is shared by all X tabs and cleared when Chrome closes. Targets drop off after 6 hours, or after 2 hours without being seen again. A ★ on the tab means a watched account posted in the last hour.

## Watchlist and author memory

While you scroll, the extension notes how fast each post is moving (views per minute, for posts 15 minutes to 24 hours old). For each author it keeps the speed of their last 8 posts. Authors whose posts usually move at 10+ or 30+ views/min get extra points (needs 3 posts seen).

Click ☆ next to an author's name on any post to watch them: their posts get +10, and their posts under an hour old go to the targets panel at any score. **Watchlist** in the settings lists watched accounts, lets you add one by handle, and suggests the fastest authors in your feed. The extension only sees posts that appear in your feed, so for every post from your top accounts, also turn on X's own notifications.

## Insights

Once X Analytics numbers are imported (see Reply log), **Insights** in the settings breaks your replies down by the post's age, speed, reply count and score, and by how you wrote the reply (AI draft as is, edited, or written yourself), tone, length, whether it asks a question, and time of day. Each bucket shows the median impressions, profile visits, and follows. The best bucket with at least 3 replies is marked ★. It also lists the authors your replies did best under. Authors where 2+ of your replies got at least 1.5× your usual median impressions get +10 on their posts.

## Providers

- OpenAI: `https://api.openai.com/v1`, default model `gpt-4o-mini`
- DeepSeek: `https://api.deepseek.com`, default model `deepseek-chat`
- MiniMax: `https://api.minimax.io/v1`, default model `MiniMax-M1`

The Advanced section allows a custom model and HTTPS base URL for another OpenAI-compatible endpoint. Chrome may ask for permission for a custom endpoint. The API key is stored in `chrome.storage.local` and is sent to the configured provider by the extension service worker.

## Train your voice

When you edit a draft in X's reply box and post it, the post and your edited reply are saved as a training example automatically (unedited drafts are not saved). You can also add examples in the settings under **Train your voice**: paste a post, click **Generate sample**, edit the reply until it sounds like you, and save it. The 8 most recent saved replies for each platform are sent as earlier turns of the conversation (the post, then your reply), so the model continues in your voice. Examples can be edited or deleted from the same list.

Every time an example is saved, changed, or deleted, the model compares each AI draft with the reply you actually wrote and updates a short list of rules about your style, shown as **Style notes** in the settings. The rules go into every prompt and override the tone setting. You can edit them; the next update builds on your changes.

## Reply log

Every reply or post you send on X is logged, including ones you write without a draft. For replies, the log keeps a snapshot of the post you answered as it looked when you clicked Reply: author, age, likes, replies, reposts, views, whether it had an image, and its target score with the reasons. It also records whether the reply started from an AI draft, the tone, and whether you edited it.

To see how each reply did, export the per-post CSV from X Analytics (**Content** tab, not Account overview) and import it under **Reply log** in the settings. Rows are matched to logged replies by text and by the time encoded in the post ID; importing a newer export refreshes the numbers. **Export log (CSV)** downloads one row per reply with the target details next to its impressions, engagements, profile visits and follows. Posts sent before logging started, or from another device, stay unmatched. The log keeps the 2,000 most recent entries in `chrome.storage.local` and is never sent anywhere.

## Images

Most posts only make sense with their images, so the extension reads up to four images per post (toggle **Analyze post images** in the settings):

- **OpenAI**: the images are attached to the request directly (the default `gpt-4o-mini` supports vision). If a custom model rejects images, the reply is retried as text only.
- **DeepSeek / MiniMax**: the chat models are text-only, so each image is first described by MiniMax's image understanding endpoint (`/v1/coding_plan/vlm`, included in the MiniMax Coding/Token Plan) and the descriptions are added to the prompt. This needs a MiniMax API key saved in the settings, even when DeepSeek is the selected provider.

If image analysis fails, the draft is still generated from the post text and image alt text.

## Android app

`android/` holds a separate Kotlin app that does the same job on top of the X Android app, since Chrome on Android can't run extensions. It uses an Accessibility Service, so it is for sideloading, not the Play Store.

- A floating ✨ button drafts a reply to the post in the middle of the screen and types it into X's reply box. It never taps X's Reply button.
- A score chip appears next to every post (green at 60+, amber at 40+, grey below), using the same scoring as the extension. The button shows the score of the middle post.
- The **Targets** tab lists posts scored 50+ that you scrolled past. Draft a reply there, copy it, and mark it done or dismiss it.
- **Voice**: when you edit a draft and send it, the post and your version are saved as a training example. The model then keeps style notes from how you change its drafts. You can edit both in the **Voice** tab.
- The **Settings** tab sets the provider (OpenAI, DeepSeek, MiniMax), the model, reasoning effort where the model supports it, tone, persona and length.

Not ported yet: the watchlist, author memory, insights, the reply log, LinkedIn, and image analysis.

### Build and install

Requires Android Studio (it bundles JDK 17 and the SDK; the project compiles against API 37). Open `android/` in Android Studio, or from `android/`:

```text
JAVA_HOME=<Android Studio>/jbr ./gradlew :app:testDebugUnitTest :app:assembleDebug
adb install -r app/build/outputs/apk/debug/app-debug.apk
```

Then open the app, choose a provider, enter its API key, and tap **Test connection**. Turn on **X Reply Assistant** in Settings > Accessibility (on Android 13+ you may first need **Allow restricted settings** in the app's info page). Reinstalling the app switches the service off, so turn it on again.

On Xiaomi/MIUI, set the app's battery saver to **No restrictions**, turn on Autostart, and don't swipe it away from recents, or the system will kill the service.

### Maintenance

X's app draws its timeline with Jetpack Compose, so posts are recognised by structure, not by view ids. All selectors live in `android/app/src/main/java/com/xreply/assistant/screen/XPostParser.kt`. If chips or drafting stop working after an X update, dump the screen with `adb shell am broadcast -a com.xreply.assistant.DUMP`, pull `files/dump.txt` with `adb shell run-as com.xreply.assistant cat files/dump.txt`, and compare it with the fixtures in `android/app/src/test/resources/x-dumps/`. The parser tests run against those fixtures.

The X app doesn't expose post IDs or text for the focused post on a post's detail page, so you can reply to posts in the feed and to replies in the list, but not to the focused post itself.

## Limitations

X and LinkedIn change their DOM periodically, so selectors may need maintenance (LinkedIn's live in the `SELECTORS` object in `src/content-linkedin.js`). The extension only drafts text; it does not automatically post, like, follow, or otherwise interact with either site on your behalf.
