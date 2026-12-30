# tollgate

Your own private AI chat, on your own Cloudflare account, with your own API keys.

tollgate is two things in one deployment:

- **A gateway** that keeps your AI vendor keys (Anthropic, OpenAI, Google) in
  one place. Each person or app gets its own sign-in key with a monthly
  budget, a list of allowed models and a rate limit. Every request is counted.
- **A chat app** (called *parley*) that works like the chat apps you know:
  conversations, history, file attachments, in Vietnamese and English.

It is for **you, your own apps, and a few people you know and answer for** — a
family, a small team. It is a personal project shared so others can learn from
it or run their own copy.

## Disclaimer

> [!WARNING]
> **Non-commercial, personal project.** tollgate is published for learning and
> for private self-hosting. It is not a product or a hosted service, nobody is
> selling it, and it must not be used to sell, resell or publicly share access
> to AI models.
>
> **Not affiliated.** It is independent software, not affiliated with,
> endorsed by or supported by Anthropic, OpenAI, Google or Cloudflare. It
> comes with no API keys and gives you no rights to any vendor's service.
>
> **You are responsible for how you run it.** Whoever deploys a copy is the
> vendor's customer and answers for everything done through it. Breaking a
> vendor's rules can get your whole vendor account suspended. As the vendors'
> terms read on 2026-12-30:
>
> - **Do not offer raw model access to other people.** Anthropic prohibits
>   reselling or proxying access to Claude without its approval; OpenAI
>   requires prior approval for services that let third parties reach its
>   models directly; Google prohibits offering a client that works
>   substantially like its API.
> - **Use only API keys** from each vendor's developer platform. Never route
>   requests through a consumer subscription (Claude Pro/Max, ChatGPT Plus and
>   the like) or its login tokens.
> - **Tell your users the truth:** that they are talking to an AI, what you
>   store about them (see [Privacy](#privacy)), and each vendor's usage rules.
>   Do not give access to children.
>
> Terms change; read the current ones before you deploy. Nothing here is legal
> advice. The software is provided "as is", with no warranty of any kind (see
> [LICENSE](LICENSE)).

## What you get

**In the chat app**

- Chat with any model you allow, with streamed replies and saved history that
  follows you between devices.
- Attach images, PDFs, Word, Excel and text files.
- **Work on files** (Claude models): hand over real files, such as several
  spreadsheets to merge, and get new files back to download.
- **Deep research** (Claude and OpenAI models): the model searches the web
  first and answers with its sources.
- **Create image** (needs an OpenAI image model).
- Stop a reply part-way, try again, or edit an earlier message.
- Vietnamese by default, English one click away. Light and dark.

**For whoever runs it**

- One place for vendor keys; users never see them.
- Per-user monthly budget in dollars, allowed models, rate limit, reply-length
  cap and file storage limit.
- A usage log and monthly spend per user and model.
- An admin web page at `/admin/`.

**For your own apps and agents**

- Anthropic-compatible (`/v1/messages`) and OpenAI-compatible
  (`/v1/chat/completions`) endpoints: change the base URL and key, keep your SDK.

## How it fits together

```
chat app, SDK or agent
   │  personal key (tg_…)
   ▼
tollgate (one Cloudflare Worker)
   │   ├─ D1 database: users, keys, prices, usage log, conversations
   │   ├─ R2 bucket: files from conversations
   │   └─ one small counter per user: budget and rate limit
   ▼  your vendor key
Anthropic / OpenAI / Google
```

| Address | What is there |
|---|---|
| `/` | the chat app |
| `/admin/` | the admin page |
| `/v1/…` | the API for apps ([docs/api.md](docs/api.md)) |

## Set it up

You need a Cloudflare account, Node.js, and an API key from at least one
vendor's developer platform. It takes about ten minutes.

```sh
npm install
npx wrangler login
npx wrangler d1 create tollgate              # copy the printed database id into wrangler.jsonc
npx wrangler r2 bucket create tollgate-files
npm run db:migrate:remote
npx wrangler secret put ADMIN_TOKEN          # a long password of your choosing, for the admin page
npx wrangler secret put ANTHROPIC_API_KEY    # and/or OPENAI_API_KEY, GOOGLE_API_KEY
npm run deploy
```

Then open `https://<your-worker-address>/admin/`, sign in with your admin
token, and:

1. **Add models** with their prices (or run `scripts/seed-claude-models.sh`
   for the Claude models).
2. **Add a user** with a monthly budget.
3. **Issue a key** for that user. It is shown once; they paste it into the
   chat app to sign in.

To try it on your own machine first:

```sh
cp .dev.vars.example .dev.vars               # fill in your keys
npm run db:migrate:local && npm run dev      # everything on http://localhost:8787
```

## Privacy

- Conversations are stored as plain text in your D1 database, and their files
  in your R2 bucket. Users can read and delete only their own. Whoever runs
  the deployment can read all of it, and should tell their users so.
- A request made without a conversation id stores no content, only token counts.
- Messages go to the AI vendor you chose, under that vendor's data terms.
- Files sent with "Work on files" are uploaded to Anthropic for the job and
  deleted there when it ends. Only the result is kept, on your deployment.
- Each request carries an anonymous id for the user (a hash, never a name or
  email), so a vendor can trace abuse to one user instead of your whole account.

## Know before you rely on it

- It is one person's project. There is no support and no promise of updates.
- Sign-in is by pasted key. There is no public sign-up, on purpose.
- There is one shared admin password and no record of who changed what.
- Costs are computed from the token counts vendors report and the prices
  *you* enter. Check them against your vendor bills.
- Deep research and image creation call vendor features that cost extra
  (web searches are charged per search).

## More

- [docs/api.md](docs/api.md) — the API for apps: endpoints, file jobs,
  research, images, stored conversations and files.
- [docs/operating.md](docs/operating.md) — the admin page and API, how limits
  work, Cloudflare AI Gateway, tests.
- [app/README.md](app/README.md) — the chat app.

## License

[MIT](LICENSE). The license covers the code only. It does not give anyone
permission to use a vendor's service in ways that vendor's terms forbid.
