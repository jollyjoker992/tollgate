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
  It lives on the gateway, so it follows the user to any device.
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
| `POST /v1/chat/completions` (streamed) | Every reply, for every vendor (the gateway translates for Claude). Sent with `x-tollgate-conversation-id` so the gateway stores the turn. |
| `GET /v1/conversations`, `GET /v1/conversations/<id>?files=inline` | The sidebar, and opening a conversation with its images. |
| `PATCH`, `DELETE /v1/conversations/<id>` | Rename and delete. |
| `GET /v1/models`, `GET /v1/me` | The model picker; the name and budget. |

Each message is kept exactly as it was first sent or received and sent back
unchanged as history. The gateway recognises unchanged messages by their
bytes, so this keeps a continued conversation from being rewritten in storage.

## Security notes

- The key is kept in the browser's local storage until the user signs out.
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
- **Very image-heavy conversations** (over 32 MB of images) cannot be opened
  in one read yet.
- **Sign-in is by pasted key.** Fine for people you issue keys to; a public
  app needs a real sign-in flow on the gateway.
- **No desktop wrapper yet.** The site is installable as a web app; a Tauri
  build can wrap the same code later.

## Layout

```
src/lib/         gateway client, streaming, message conversion, image prep,
                 and reading text out of PDF, Office and text files
src/useChat.ts   all chat state for a signed-in session
src/components/  sign-in, sidebar, messages, composer
src/styles.css   the whole look, light and dark
```

## License

MIT. See [LICENSE](LICENSE).
