# Client API

Everything an app or agent can call on a tollgate deployment. For what the project is and how to set it up, see the [README](../README.md).

Authenticate with a tollgate key as `x-api-key` or `Authorization: Bearer`.

| Endpoint | Use |
|---|---|
| `POST /v1/messages` | Anthropic Messages API, passed through unchanged (tools, thinking, caching, streaming). Model is the plain Claude id. |
| `POST /v1/messages/count_tokens` | Anthropic token counting. Free. |
| `POST /v1/chat/completions` | OpenAI-compatible, for any vendor. Model is `<provider>/<model>`, e.g. `openai/…`, `google/…`, `anthropic/…`. Claude is served through Anthropic's own API; see below. |
| `GET /v1/models` | Models this key may use. |
| `GET /v1/me` | This key's budget, spend, limits and file storage used. |
| `GET /v1/conversations`, `GET|PATCH|DELETE /v1/conversations/<id>` | Stored history; see [Conversation history](#conversation-history). |
| `GET /v1/files/<id>` | A file from a stored conversation; see [Files](#files). |

**Claude on `/v1/chat/completions`.** A request for an `anthropic/…` model
is translated to Anthropic's Messages API and the answer translated back, so
Claude does not go through Anthropic's own OpenAI-compatible endpoint (which
Anthropic describes as not meant for production). Text, images, PDFs (as
`file` parts), system messages, stop sequences and streaming are covered. Sampling settings
(`temperature`, `top_p`) are dropped, because current Claude models reject them. Tool use is not translated: use `/v1/messages` for it.

**User ids for the vendor.** Each request carries an opaque id for the
gateway user (a hash, never a name or email): `metadata.user_id` for
Anthropic, `safety_identifier` for OpenAI. Vendors use it to trace abuse to
one user instead of the whole account. A caller that sets its own value keeps
it. Nothing is sent to Google, whose compatible endpoint has no documented
field for it.

An Anthropic SDK or agent needs only a base URL and key change:

```sh
export ANTHROPIC_BASE_URL=https://tollgate.<you>.workers.dev
export ANTHROPIC_API_KEY=tg_…
```

An OpenAI SDK uses `baseURL: "https://tollgate.<you>.workers.dev/v1"`.

Refusals use the calling API's own error shape:

| Status | Meaning |
|---|---|
| 401 | Missing, revoked or disabled key |
| 402 | Monthly budget used up (resets on the 1st, UTC) |
| 403 | Model not on this key's allowlist |
| 404 | Model not registered |
| 413 | Body larger than `MAX_BODY_BYTES` |
| 429 | Rate limit, or remaining budget is held by in-flight requests; see `retry-after` |

## Working on files with code (Claude models)

A chat request for a Claude model can carry real files for Claude to work on
with code, in Anthropic's code execution sandbox: merge spreadsheets, convert
documents, clean data, and hand back new files.

```jsonc
POST /v1/chat/completions
{
  "model": "anthropic/claude-sonnet-5-6",
  "stream": true,                       // required
  "tollgate_code_execution": true,
  "messages": [{ "role": "user", "content": [
    { "type": "file", "file": { "filename": "jan.xlsx", "file_data": "data:...;base64,..." } },
    { "type": "text", "text": "Merge these into one workbook." }
  ]}]
}
```

Everything happens inside that one request:

1. the files (at most 10, within `MAX_BODY_BYTES`) are uploaded to Anthropic, set to expire after one hour;
2. Claude runs code on them in a fresh container;
3. the stream carries the reply as usual, a `delta.tollgate_status: "working"` chunk while code runs, and near the end one `delta.files` chunk: `[{ name, type, data }]` (base64) with the files Claude made;
4. every file, uploaded and produced, is deleted at Anthropic, also when the client leaves early or the job fails.

No vendor file id or container id is ever accepted from or shown to a client,
and a container is never reused between requests, so one user's files cannot be
reached from another user's request. If the delete in step 4 fails, the upload
still expires within the hour. Anthropic may keep container data for up to 30
days on its side; code execution is not covered by zero data retention.

With a conversation id, the turn is stored like any other. The uploaded files
are **not** kept (the stored message is the request without its `file` parts).
The files Claude made are kept with the reply, within the user's storage
limit: the stored assistant message lists them as
`tollgate_outputs: [{ name, type, file_id, bytes }]`, and each is downloaded
from `/v1/files/<file_id>`.

Token use is metered as usual. Container time is billed by Anthropic to the
gateway owner (free up to a monthly allowance, then per container-hour) and is
not charged against a user's budget.

## Research and image creation

Two more switches on `/v1/chat/completions`, both used by the chat app's "+" menu:

- `"tollgate_research": true` (Claude and OpenAI models, streamed): the model
  searches the web before answering. Claude gets Anthropic's web search tool;
  an OpenAI model is asked through OpenAI's Responses API with its `web_search`
  tool, and its citations are put into the answer as links
  (`delta.tollgate_text` carries the answer again with them in place). The stream carries
  `delta.tollgate_status: "searching"` while a search runs and, near the end,
  `delta.sources: [{ url, title }]` with the pages the answer cites. Stored
  replies keep them as `tollgate_sources`. Each search is charged to the user
  at $10 per 1,000 (what both vendors charge) on top of tokens.
- `"tollgate_image": true` (OpenAI image models, e.g. `openai/gpt-image-2.6-flare`):
  the last user message is sent as the prompt to OpenAI's `/images/generations`.
  The picture comes back as `delta.images` (or `message.images` when not
  streamed) and is stored with the conversation like any other file. Cost is
  metered from the token counts OpenAI reports, at the prices set for the model.

The app offers "Create image" only when the user is allowed a model whose id
contains `image` from OpenAI; such models are left out of the chat model picker.

## Conversation history

Storage is opt-in per request. Send a conversation id of your choosing
(8-64 letters, digits, `-` or `_`; a UUID works) with a proxy request:

```
x-tollgate-conversation-id: 3f6c1c1e-8f1b-4f6e-9a55-0d2f6b7a1c11
```

The gateway then stores that request's messages and the vendor's reply under
that id, for that user. A request without the header leaves no content behind,
only the token counts in the usage log.

| Endpoint | Returns |
|---|---|
| `GET /v1/conversations?limit=&before=` | The caller's conversations, most recently active first, without messages. `next_before` pages. |
| `GET /v1/conversations/<id>?after=&limit=&files=inline` | One conversation with its messages in order. `next_after` pages. |
| `PATCH /v1/conversations/<id>` | Sets `title`. |
| `DELETE /v1/conversations/<id>` | Deletes it and its messages. |

What is kept:

- **Per conversation:** `id`, `title` (the first user message until you set
  one), `api` (which endpoint it uses), `model`, `system` prompt (Anthropic
  format), `message_count`, token and cost totals, `created_at`, `updated_at`.
- **Per message:** `seq`, `role`, and `message`, which is the message exactly
  as the vendor API takes or returns it, so the list can be sent back as the
  next request's `messages`.
- **Per reply, as the vendor reported it:** `vendor_id` (`msg_…`,
  `chatcmpl-…`), `model`, `stop_reason`, token `usage`, `cost_usd`,
  `request_id` (matches the usage log) and `complete`. A streamed reply is
  rebuilt into the same message a non-streamed response carries, including
  tool calls and thinking blocks.

How it stays in step with the client:

- Each request carries the whole conversation so far. The gateway keeps the
  stored messages that still match and replaces the rest, so an edited
  message or a regenerated reply rewrites the tail and never duplicates it.
- A conversation stays on the endpoint it started on.
- A failed request stores nothing. A stream cut part-way stores the partial
  reply with `complete: false`.
- Files inside messages are stored apart from the text; see [Files](#files).
  A message whose text alone is over 1 MB is replaced by a placeholder and
  marked `truncated`.
- Tool definitions are not stored.

### Files

Files that travel inside messages are part of the stored conversation, in
both directions: images, PDFs and audio a user sends, and images a model
returns. The vendor always receives the request unchanged. For storage, the
file's bytes go to R2 and the message keeps a small reference:

| Sent as | Stored as |
|---|---|
| Anthropic `{"type":"base64","media_type":…,"data":…}` | `{"type":"tollgate_file","file_id":"<id>","media_type":…,"bytes":…}` |
| A `data:<type>;base64,…` URL (OpenAI `image_url`, `file_data`, generated `images`) | `"tollgate-file:<id>"` |
| OpenAI `input_audio.data` | `"tollgate-file-raw:<id>"` |

- **Reading.** Each stored message lists its `files` (`id`, `media_type`,
  `bytes`). Fetch one with `GET /v1/files/<id>`, or read the conversation
  with `?files=inline` to get every message back exactly as it was sent,
  ready to replay. Inline reads are capped at 32 MB of files per call; page
  with `limit` and `after` beyond that.
- **Stored once.** A file's id is the SHA-256 of its bytes. Clients resend
  the whole conversation every turn, and the same image sent again, in any
  of a user's conversations, takes no more space.
- **Storage limit.** Each user has `storage_limit_mb` (default 1024; 0 stores
  no files). When a new file does not fit, the user's oldest stored files are
  deleted to make room, except files the same request uses. A message that
  loses a file this way keeps its reference, is marked `truncated`, and no
  longer lists the file. A file larger than the whole limit is not kept: the
  request still works, its reference id is prefixed `unstored-`, and the
  message is marked `truncated`.
- **Deletion.** A file is deleted when the last message using it is deleted
  or replaced, and all of a user's files go when the user is deleted.
- **Not covered.** Files uploaded to a vendor's own Files API and referenced
  by a vendor file id are not proxied or stored. Payloads under 4 KB stay
  inline in the message.

### Privacy

Stored conversations sit in the deployment's D1 database as plain text, and
their files in its R2 bucket. Users can read and delete only their own
through the API, deleting a user deletes theirs, and there is no admin
endpoint that reads them. Whoever operates the deployment can still read the
database and the bucket, and must tell their users so.
