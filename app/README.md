# parley

The chat app for the [tollgate](../README.md) gateway, kept in the same
repository and served by the same Worker at `/`. One web codebase that is the
website and, later, the desktop app. It has no backend of its own:
conversations, files, models and budgets all come from the gateway.

> [!NOTE]
> parley is independent software, not affiliated with any AI vendor. Whoever
> deploys it for other people is responsible for meeting the vendors' terms
> through their gateway; see the disclaimer in tollgate's README.

## What it does

- **Chat** with streamed replies, rendered as markdown with highlighted code,
  tables and copy buttons.
- **History** in a sidebar, grouped by recency, with search, rename and delete.
  It is stored on the gateway, so it follows the user to any device, and it is
  **encrypted on the device first**, so the gateway cannot read it; see
  [Encryption](#encryption).
- **Models:** pick any model the key is allowed to use, per message.
- **Files:** attach by button, paste or drag and drop; see [Files](#files).
- **Stop, try again, edit:** stop a reply part-way (this ends the model call
  itself, through the gateway, so it stops costing), ask again for the last
  reply, or edit an earlier message and continue from there.
- **Budget:** what is left of this month's budget is always visible.
- **Vietnamese and English.** Vietnamese is the default; see [Languages](#languages).
- **Settings:** language, appearance, text size, default model, send key,
  custom instructions, usage and limits, export and delete; see [Settings](#settings).
- **Light and dark** follow the system; narrow screens get a slide-over sidebar.

Keys: Enter sends, Shift+Enter makes a new line, Esc stops a reply,
Ctrl/Cmd+Shift+O starts a new chat.

## Encryption

Chats, their titles, custom instructions and attached images are encrypted in
the app before they are stored. The server, and whoever runs it, holds only
ciphertext.

- **Setting up.** On first use the app asks for an encryption passphrase
  (separate from the sign-in key, which the admin issues and so knows). It
  then shows a recovery code once.
- **Another device.** Signing in there asks for the passphrase. "Remember on
  this device" keeps the key in the browser between visits; leave it off on a
  shared computer.
- **Forgotten passphrase.** The recovery code sets a new one. If both are
  lost, the chats cannot be recovered by anyone. That is the point: nobody
  else has a way in.
- **Settings** has change passphrase and "lock this device". Signing out
  forgets the key on the device.

What it does not hide: each message still passes through the gateway on its
way to the model, and the model's vendor reads it. Usage (time, model, token
counts, cost) stays visible to the admin. And because a web app's code comes
from the server each visit, a dishonest operator could serve code that leaks
the key; a signed desktop build is the answer for anyone who needs that
guarantee.

How it is built (`src/lib/crypto.ts`, Web Crypto only):

| Piece | What it is |
|---|---|
| Content key | 32 random bytes made on the device. Never stored or sent as it is. |
| Working keys | Derived from it with HKDF: one for AES-256-GCM encryption, one (HMAC) for naming files. Kept as non-extractable keys, in IndexedDB when remembered. |
| Key record | The content key locked twice: under the passphrase (PBKDF2-SHA256, 600,000 rounds) and under the recovery code (160 random bits). This is what the server keeps. |
| Each message, title, file | Encrypted with a fresh nonce and bound to its place (user, conversation, position), so the server cannot swap one for another unnoticed. |
| File ids | A keyed hash of the content: the same image is stored once, and the id says nothing about it. |

After each turn the app uploads only the messages that changed; an edit or a
retry replaces the tail. Chats stored before encryption existed are
encrypted, and their plain copies deleted, the first time the app is opened.

## Files

Any file a model can read can be attached. What happens depends on the kind:

| Kind | How the model gets it |
|---|---|
| Images (PNG, JPEG, WebP, GIF…) | As an image. Large ones are scaled down first. |
| Text of any sort: code, scripts, Markdown, CSV, JSON, logs, HTML, SVG… | As its text, whatever the extension. |
| PDF | As the text in it. |
| Word, PowerPoint, Excel (`.docx`, `.pptx`, `.xlsx`) | As the text in it: paragraphs, slides, or sheets as tab-separated rows. |

Refused, with a message saying why:

- **Programs and system files**: executables, installers, libraries, disk
  images and the like. They are recognised by extension and by their first
  bytes, so a renamed program is still refused.
- **Files with no text to read**: archives, audio, video, fonts, databases,
  old binary Office formats, and anything else that is not text.
- **Scanned PDFs** with no selectable text (attach images of the pages).
- **Files that are too large**: over 20 MB, or more than 300,000 characters
  of text (600,000 across one message).

Why text: every vendor accepts text, so a document works the same with every
model. The shared chat endpoint this app uses takes PDFs natively on OpenAI
only; Anthropic's rejects file parts and Google's does not document them. The
cost is that charts, layout and pictures inside a PDF or Office file are not
seen. Clicking an attached document shows exactly the text the model received.

Files are read in the browser. Scripts and code are only ever read as text;
nothing attached is run.

## Settings

Opened from the account name at the bottom of the sidebar (address `#/settings`).

| Section | What it holds |
|---|---|
| General | Language; appearance (match system, light, dark); text size for messages. |
| Chat | Model for new chats; which key sends (Enter, or Ctrl/Cmd+Enter); custom instructions. |
| Usage this month | Budget and file storage used; rate and reply-length limits; models the key may use. |
| Your data | Export every chat as one JSON file; delete every chat (after a confirmation). |
| Account | Name, server, the key (masked), and sign out. |
| Keyboard shortcuts | The keys, following the chosen send key. |

- **Custom instructions** are sent as the system message of each new chat. A
  chat keeps the instructions it started with: changing them later reaches
  new chats only, so a stored conversation is never rewritten.
- **Where settings live:** in the browser, per device. Signing out clears the
  key, the custom instructions and the default model, and keeps the language
  and the look.
- **Export** holds messages and their details; attached images are left out
  (they appear as references).

## Languages

The interface is in Vietnamese by default, with English one click away: on the
sign-in screen, and in Settings. The
choice is remembered in the browser and applies at once, without a reload.

All text lives in `src/lib/i18n.ts`, one entry per piece of text and language.
Text with a variable part is a function, so each language orders its own
words, and numbers and dates follow each language's conventions. A test fails
if any entry is missing or left the same in both languages. To add a
language, add a dictionary there and list it in `LANGUAGES`.

Not translated: what a model writes (it answers in the language it is asked
in), conversation titles, and the rare error passed through from the server
word for word.

## Run it

From the repository root (see the root README for the gateway's setup):

```sh
npm install
npm run dev        # the whole site on http://localhost:8787
npm run dev:app    # optional: this app alone with live reload, on :5173
```

Sign in with a tollgate key (`tg_…`), issued from the admin page at `/admin/`.

```sh
npm test -w app          # this app's unit tests
npm run typecheck -w app
npm run deploy           # builds the site and deploys the Worker that serves it
```

## How it talks to the gateway

| Call | For |
|---|---|
| `POST /v1/chat/completions` (streamed) | Every reply, for every vendor (the gateway translates for Claude). The gateway relays it and stores nothing of its content. |
| `/v1/vault/*` | Everything stored: the locked key, and conversations and images as ciphertext. |
| `GET /v1/models`, `GET /v1/me` | The model picker; the name and budget. |

## Security notes

- The sign-in key is kept in the browser's local storage until the user signs out.
  Anything able to run script on the page could read it, so: model output is
  rendered with `react-markdown`, which never inserts raw HTML; links open in
  a new tab without a referrer; and the production build is served with a
  content security policy (`public/_headers`) that allows no inline or
  third-party script.
- The app loads nothing from other sites.

## Known limits

- **Documents are read as text.** Pictures, charts and layout inside PDFs and
  Office files are not seen by the model; see [Files](#files).
- **A stopped reply is charged by estimate.** Stopping ends the model call
  before the vendor reports token counts, so the gateway estimates them.
- **PDFs are still read as text here**, even though the gateway can now pass
  PDFs to Claude and OpenAI as files, because Gemini's compatible endpoint
  does not document file input and one behaviour for every model is simpler.
- **Sign-in is by pasted key.** Fine for people you issue keys to; a public
  app needs a real sign-in flow on the gateway.
- **No desktop wrapper yet.** The site is installable as a web app; a Tauri
  build can wrap the same code later.

## Layout

```
src/lib/         gateway client, streaming, encryption and the vault client, image prep,
                 and reading text out of PDF, Office and text files
src/useChat.ts   all chat state for a signed-in session
src/components/  sign-in, sidebar, messages, composer
src/styles.css   the whole look, light and dark
```

## License

MIT. See [LICENSE](LICENSE).
