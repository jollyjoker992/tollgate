# Operating a deployment

The admin page, the admin API, how limits are enforced, and optional routing through Cloudflare AI Gateway. Setup itself is in the [README](../README.md#set-it-up).

## Admin page

`https://tollgate.<you>.workers.dev/admin/` is a web page for the same things
the admin API does: an overview of the month's spend, users (limits, keys,
reset, delete), models and prices, and the usage log.

- Sign in with `ADMIN_TOKEN`. The page keeps it for the browser tab only and
  sends it with each API call; closing the tab forgets it.
- The page itself is public static content with no data in it; every figure
  comes from `/admin/*` calls, which need the token.
- It is served with a strict content security policy and loads nothing from
  other sites.
- There is one shared admin token: no per-admin accounts and no record of who
  changed what. To put real logins in front of it, protect `/admin/*` with
  Cloudflare Access.

The files are in `public/admin/` (plain HTML, CSS and JavaScript, no build step).

## Admin API

All under `/admin`, with `Authorization: Bearer $ADMIN_TOKEN`.

```sh
A="authorization: Bearer $ADMIN_TOKEN"; J="content-type: application/json"; U=https://tollgate.<you>.workers.dev

# Register a model with its price (USD per million tokens)
curl -X PUT $U/admin/models/openai/<model> -H "$A" -H "$J" \
  -d '{"input_price":1,"output_price":4,"cache_read_price":0.1,"max_output_tokens":16000}'

# Create a user, then issue a key (shown once)
curl -X POST $U/admin/users -H "$A" -H "$J" \
  -d '{"name":"Ann","monthly_budget_usd":10,"rpm":20,"max_output_tokens":8000,"allowed_models":["anthropic/claude-sonnet-5-6"]}'
curl -X POST $U/admin/users/<user_id>/keys -H "$A" -H "$J" -d '{"name":"laptop"}'
```

| Route | Action |
|---|---|
| `GET /models`, `PUT /models/<id>`, `DELETE /models/<id>` | Manage models and prices |
| `GET /users`, `POST /users`, `GET|PATCH|DELETE /users/<id>` | Manage users; `GET` one includes current spend and storage used; `DELETE` also removes their conversations and files |
| `POST /users/<id>/reset-usage` | Clear this month's spend |
| `GET|POST /users/<id>/keys`, `DELETE /keys/<id>` | List, issue and revoke keys |
| `GET /usage?user_id=&limit=` | Per-request usage log |
| `GET /usage/summary?period=YYYY-MM` | Spend by user and model |

User fields: `name`, `email`, `status` (`active`/`disabled`), `monthly_budget_usd`
(0 = no access), `rpm` (0 = unlimited), `max_output_tokens`, `allowed_models`
(model ids, or `["*"]`), `storage_limit_mb` (file storage; default 1024).

## How limits work

- **Budget.** Cost is computed from the vendor's reported token counts and the
  model's prices. While a request is in flight, an estimate is held against the
  budget, so parallel requests cannot overspend. A request is admitted while any
  budget remains, so the last one can overshoot by at most its own cost.
- **Streaming.** The stream passes through untouched and is read on the way
  for the vendor's final usage report.
- **Stopping.** If the client goes away during a streamed reply (an app's Stop
  button, a closed tab, a dropped connection), the gateway ends the vendor
  call too, so the model stops generating and stops costing. The vendor's
  usage report never arrives in that case, so what was received is charged by
  estimate (four characters to a token; a flat amount per inline file), the
  log row is marked `complete = 0`, and a stored conversation keeps the
  partial reply marked `complete: false`. A request that is not streamed
  cannot be stopped part-way.
- **Output cap.** `max_tokens` above the user's or model's cap is lowered to it.
- **Cache writes** are charged at one rate; Anthropic's 1-hour cache writes cost
  more upstream than is charged here.

## Through Cloudflare AI Gateway (optional)
Set the base URLs in `wrangler.jsonc` to the gateway's provider endpoints:

```
ANTHROPIC_BASE_URL = https://gateway.ai.cloudflare.com/v1/<account_id>/<gateway_id>/anthropic
OPENAI_BASE_URL    = https://gateway.ai.cloudflare.com/v1/<account_id>/<gateway_id>/openai
```

Set the `CF_AIG_TOKEN` secret if the gateway requires authentication. If the
gateway stores the vendor keys (BYOK), leave the vendor key secrets unset.
Google is sent straight to Gemini's OpenAI-compatible endpoint by default;
routing it through AI Gateway is untested.

## Tests

```sh
npm test          # unit tests, gateway and app
npm run smoke     # end to end: the real Worker locally against a fake vendor
npm run typecheck # gateway and app
```
