# parley

The chat app that comes with [tollgate](../README.md). It is served by the same
deployment at `/` and has no backend of its own: sign-in, conversations, files,
models and budgets all come from the gateway.

> [!NOTE]
> Part of a non-commercial, personal project, not affiliated with any AI
> vendor. Read the [disclaimer](../README.md#disclaimer) before
> giving anyone else access.

## What it does

- **Chat** with streamed replies, shown with formatting, tables and code.
- **History** in a sidebar, grouped by date, with search, rename and delete.
  It is stored on the gateway, so it follows you to any device.
- **Models:** choose any model your key is allowed to use.
- **The + menu:**
  - *Attach files* — images, PDFs, Word, Excel, text and code.
  - *Deep research* — the model searches the web and answers with sources
    (Claude and OpenAI models).
  - *Create image* — describe a picture and get it made (shown only when an
    OpenAI image model is available to you).
- **Work on files:** with a Claude model, spreadsheets are handed over as real
  files so the model can change them with code and give new files back. The
  steps it took are shown apart from its answer.
- **Stop, try again, edit:** stopping also stops the model on the vendor's
  side, so it stops costing.
- **Budget:** what is left this month is always visible.
- **Titles:** a new conversation is named by the model, from its first
  question and answer.
- **Phones and installing:** laid out for touch on small screens, and it can be
  installed to the home screen (Settings → App, or "Add to Home Screen" in
  Safari). The installed app keeps a copy of itself, so it opens without a
  connection; it never keeps messages or files on the device.
- **Settings:** language, appearance, text size, default model, send key,
  custom instructions, usage and limits, export and delete.
- **Vietnamese and English**, Vietnamese by default. Light and dark.

Keys: Enter sends, Shift+Enter makes a new line, Esc stops a reply,
Ctrl/Cmd+Shift+O starts a new chat.

## Files

| Kind | How the model gets it |
|---|---|
| Images | As an image. Large ones are scaled down first. |
| Text, code, CSV, JSON, HTML… | As text. |
| PDF, Word, PowerPoint | As the text inside. Pictures and layout are not seen. |
| Excel | With a Claude model: as the real file, worked on with code ("Work on files", which can be switched off). Otherwise as the text of its sheets. |
| Too long to read as text, archives, databases | With a Claude model: as real files to work on. Otherwise refused. |

Always refused, with a message saying why: programs and system files
(recognised by name and by content, so a renamed one is still refused), audio,
video and fonts, scanned PDFs with no text, and files over 20 MB. A file job
takes at most 10 files and 12 MB in total.

Files sent with "Work on files" go to the AI vendor as they are and are
deleted there when the job ends. They are not kept in the conversation: a
follow-up that needs them means attaching them again. The files the model
makes are kept and can be downloaded later.

Nothing attached is ever run on your device.

## Run it

From the repository root (the root README covers the gateway's setup):

```sh
npm install
npm run dev        # the whole site on http://localhost:8787
npm run dev:app    # optional: this app alone with live reload, on :5173
```

Sign in with a tollgate key (`tg_…`), issued from the admin page at `/admin/`.

```sh
npm test -w app
npm run typecheck -w app
```

## Languages

All text lives in `src/lib/i18n.ts`, one entry per piece of text and language.
A test fails if any entry is missing or left the same in both languages. To
add a language, add a dictionary there and list it in `LANGUAGES`. What a
model writes is not translated: it answers in the language it is asked in.

## Security notes

- The sign-in key is kept in the browser's local storage until you sign out.
  Sign out on shared computers.
- Model output is never inserted as raw HTML, links open in a new tab, and the
  site is served with a content security policy that allows no inline or
  third-party script. The app loads nothing from other sites.

## Known limits

- Documents other than spreadsheets are read as text; charts and pictures
  inside them are not seen.
- A stopped reply is charged by estimate, because the vendor never reports
  its token count.
- Conversations holding more than 32 MB of images cannot be opened in one read.
- Web only for now; the site can be installed as a web app.

## Layout

```
src/lib/         gateway client, streaming, messages, reading files, languages
src/useChat.ts   all chat state for a signed-in session
src/components/  sign-in, sidebar, messages, composer, settings
src/styles.css   the whole look, light and dark
```

## License

[MIT](../LICENSE).
