import type { Context } from 'hono';
import { ChatStream, fromAnthropicError, fromAnthropicResponse, toAnthropicRequest } from './anthropic-chat';
import { mayUse, newId, sha256Hex } from './auth';
import { CONVERSATION_HEADER, CONVERSATION_ID, conversationApi, saveTurn } from './conversations';
import { errorResponse } from './errors';
import { costMicro, microToUsd } from './pricing';
import { upstreamHeaders, upstreamUrl } from './providers';
import { quotaFor } from './quota';
import { ResearchStream, toResponsesRequest } from './openai-research';
import {
  CODE_EXECUTION_TOOL, deleteJobFiles, encode, fetchJobFile, JOB_API_VERSION, JOB_INSTRUCTIONS, MAX_JOB_ROUNDS, producedFileIds,
  RESEARCH_INSTRUCTIONS, Sources, takeJobFiles, uploadJobFile, WEB_SEARCH_MICRO, WEB_SEARCH_TOOL, type JobFile,
} from './sandbox';
import { ReplyCollector, replyFromBody, type Reply } from './transcript';
import type { Api, AppEnv, ModelRow, Provider } from './types';
import { estimateTokens, StreamMeter, usageFromBody, ZERO_USAGE, type Usage } from './usage';

type Ctx = Context<AppEnv>;

const DEFAULT_MAX_BODY = 10 * 1024 * 1024;
/** Output tokens assumed when a request sets no limit and no cap applies. */
const DEFAULT_OUTPUT_TOKENS = 4096;
/**
 * Most output tokens held against the budget while a request is in flight.
 * Holding the full max_tokens would block a user's parallel requests (agents
 * make many) long before the budget is really spent.
 */
const RESERVE_OUTPUT_TOKENS = 8192;

const PASSED_BACK = ['content-type', 'request-id', 'x-request-id', 'retry-after'];

interface Prepared {
  body: Record<string, any>;
  bytes: number;
  model: ModelRow;
}

/** Looks a model up by its gateway id ("anthropic/claude-…") or by the vendor's own id. */
async function findModel(db: D1Database, api: Api, name: string): Promise<ModelRow | null> {
  const { results } = await db
    .prepare('SELECT * FROM models WHERE id = ?1 OR upstream_model = ?1')
    .bind(name)
    .all<ModelRow>();
  return (
    results.find((m) => m.id === name) ??
    (api === 'messages' ? results.find((m) => m.provider === 'anthropic') : results[0]) ??
    null
  );
}

/** Reads and checks the request: size, JSON, model exists, user may use it. */
async function prepare(c: Ctx, api: Api): Promise<Prepared | Response> {
  const { user } = c.get('auth');
  const limit = Number(c.env.MAX_BODY_BYTES) || DEFAULT_MAX_BODY;
  const tooLarge = () => errorResponse(api, 413, 'request_too_large', `Request body exceeds ${limit} bytes.`);

  if (Number(c.req.header('content-length') ?? 0) > limit) return tooLarge();
  const raw = await c.req.arrayBuffer();
  if (raw.byteLength > limit) return tooLarge();

  let body: any;
  try {
    body = JSON.parse(new TextDecoder().decode(raw));
  } catch {
    return errorResponse(api, 400, 'invalid_request_error', 'Request body is not valid JSON.');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body) || typeof body.model !== 'string') {
    return errorResponse(api, 400, 'invalid_request_error', 'Request body must be a JSON object with a "model" string.');
  }

  const model = await findModel(c.env.DB, api, body.model);
  if (!model || !model.enabled) {
    return errorResponse(api, 404, 'not_found_error', `Model "${body.model}" is not available on this gateway.`);
  }
  if (api === 'messages' && model.provider !== 'anthropic') {
    return errorResponse(api, 400, 'invalid_request_error', `Model "${model.id}" is not served by /v1/messages; use /v1/chat/completions.`);
  }
  if (!mayUse(user, model.id)) {
    return errorResponse(api, 403, 'permission_error', `Your key is not allowed to use model "${model.id}".`);
  }

  body.model = model.upstream_model;
  return { body, bytes: raw.byteLength, model };
}

/** Applies the output cap to the request and returns the output limit now in force. */
function clampOutput(api: Api, body: Record<string, any>, model: ModelRow, userCap: number | null): number {
  const caps = [userCap, model.max_output_tokens].filter((v): v is number => typeof v === 'number' && v > 0);
  const cap = caps.length ? Math.min(...caps) : null;

  const field =
    api === 'messages' || typeof body.max_tokens === 'number'
      ? 'max_tokens'
      : typeof body.max_completion_tokens === 'number'
        ? 'max_completion_tokens'
        : null;

  if (field && typeof body[field] === 'number') {
    if (cap && body[field] > cap) body[field] = cap;
    return body[field];
  }
  if (api === 'chat' && cap) {
    // No limit given: set one. Newer OpenAI models reject `max_tokens`.
    body[model.provider === 'openai' ? 'max_completion_tokens' : 'max_tokens'] = cap;
    return cap;
  }
  return cap ?? DEFAULT_OUTPUT_TOKENS;
}

function passBack(upstream: Headers, requestId: string): Headers {
  const headers = new Headers();
  for (const name of PASSED_BACK) {
    const value = upstream.get(name);
    if (value) headers.set(name, value);
  }
  headers.set('x-tollgate-request-id', requestId);
  return headers;
}

/**
 * Adds an opaque id for the gateway user to the vendor request, where the
 * vendor has a field for one. Vendors use it to trace abuse to one end user
 * instead of holding the whole account responsible. It is a hash, never a
 * name or email, and a caller's own value is left alone.
 */
async function tagUser(outgoing: Record<string, any>, wire: Api, provider: Provider, userId: string): Promise<void> {
  const opaque = async () => (await sha256Hex(`tollgate-user:${userId}`)).slice(0, 32);
  if (wire === 'messages') {
    if (typeof outgoing.metadata?.user_id !== 'string') outgoing.metadata = { ...(outgoing.metadata ?? {}), user_id: await opaque() };
  } else if (provider === 'openai') {
    if (typeof outgoing.safety_identifier !== 'string') outgoing.safety_identifier = await opaque();
  }
}

export async function proxy(c: Ctx, api: Api): Promise<Response> {
  const started = Date.now();
  const { user, keyId } = c.get('auth');

  const prepared = await prepare(c, api);
  if (prepared instanceof Response) return prepared;
  const { body, model } = prepared;

  // Conversation storage is opt-in per request, by header.
  const conversationId = c.req.header(CONVERSATION_HEADER) ?? null;
  if (conversationId !== null) {
    if (!CONVERSATION_ID.test(conversationId)) {
      return errorResponse(api, 400, 'invalid_request_error', `${CONVERSATION_HEADER} must be 8-64 letters, digits, "-" or "_".`);
    }
    if (!Array.isArray(body.messages)) {
      return errorResponse(api, 400, 'invalid_request_error', '"messages" must be an array.');
    }
    const startedOn = await conversationApi(c.env.DB, user.id, conversationId);
    if (startedOn && startedOn !== api) {
      const path = startedOn === 'messages' ? '/v1/messages' : '/v1/chat/completions';
      return errorResponse(api, 400, 'invalid_request_error', `Conversation "${conversationId}" was started on ${path} and can only continue there.`);
    }
  }

  // Claude asked for on the chat endpoint is sent through Anthropic's own
  // Messages API and the answer translated back. `wire` is the format spoken
  // with the vendor; `api` stays the format spoken with the caller.
  const translate = api === 'chat' && model.provider === 'anthropic';
  const wire: Api = translate ? 'messages' : api;
  const callerWantsUsage = body.stream_options?.include_usage === true;

  // A file job: Claude works on the request's files with code, in Anthropic's
  // sandbox, and the files it makes come back in the same response.
  let jobFiles: JobFile[] | null = null;
  if (body.tollgate_code_execution === true) {
    if (!translate) return errorResponse(api, 400, 'invalid_request_error', 'Working on files with code is available for Claude models on /v1/chat/completions.');
    if (body.stream !== true) return errorResponse(api, 400, 'invalid_request_error', 'A file job must be streamed.');
    const taken = takeJobFiles(body);
    if ('error' in taken) return errorResponse(api, 400, 'invalid_request_error', taken.error);
    jobFiles = taken.files;
  }

  // Research: Claude searches the web before answering, and the pages it used come back with the reply.
  const research = body.tollgate_research === true;
  if (research) {
    if (api !== 'chat' || (model.provider !== 'anthropic' && model.provider !== 'openai')) return errorResponse(api, 400, 'invalid_request_error', 'Research is available for Claude and OpenAI models on /v1/chat/completions.');
    if (body.stream !== true) return errorResponse(api, 400, 'invalid_request_error', 'Research must be streamed.');
  }

  // Image creation: the last user message is the prompt for an OpenAI image model.
  const image = body.tollgate_image === true;
  let imagePrompt = '';
  if (image) {
    if (api !== 'chat' || model.provider !== 'openai') return errorResponse(api, 400, 'invalid_request_error', 'Image creation is available for OpenAI image models on /v1/chat/completions.');
    const last = Array.isArray(body.messages) ? [...body.messages].reverse().find((m: any) => m?.role === 'user') : null;
    const parts = typeof last?.content === 'string' ? [last.content] : Array.isArray(last?.content) ? last.content.filter((p: any) => p?.type === 'text').map((p: any) => String(p.text ?? '')) : [];
    imagePrompt = parts.join('\n').trim().slice(0, 32_000);
    if (!imagePrompt) return errorResponse(api, 400, 'invalid_request_error', 'Describe the image to create.');
  }

  let outgoing = body;
  if (translate) {
    const translated = toAnthropicRequest(body);
    if (!translated.ok) return errorResponse(api, 400, 'invalid_request_error', translated.message);
    outgoing = translated.body;
  }

  const maxOutput = clampOutput(wire, outgoing, model, user.max_output_tokens);
  const stream = body.stream === true;
  if (stream && wire === 'chat') {
    // Without this the vendor sends no token counts on a streamed response.
    outgoing.stream_options = { ...(outgoing.stream_options ?? {}), include_usage: true };
  }
  await tagUser(outgoing, wire, model.provider, user.id);

  const requestId = newId('req');
  const quota = quotaFor(c.env, user.id);
  const inputEstimate = estimateTokens(body);
  const estimate = costMicro(
    { input: inputEstimate, output: Math.min(maxOutput, RESERVE_OUTPUT_TOKENS), cacheRead: 0, cacheWrite: 0 },
    model,
  );
  const admitted = await quota.reserve({ id: requestId, budget: user.monthly_budget_micro, rpm: user.rpm, estimate });
  if (!admitted.ok) {
    if (admitted.reason === 'budget') {
      return errorResponse(
        api,
        402,
        'billing_error',
        `Monthly budget used up ($${microToUsd(admitted.spent).toFixed(2)} of $${microToUsd(user.monthly_budget_micro).toFixed(2)}). It resets on the 1st (UTC).`,
      );
    }
    const message =
      admitted.reason === 'rate'
        ? `Rate limit of ${user.rpm} requests per minute reached.`
        : 'Your remaining budget is held by requests still in progress. Retry shortly.';
    return errorResponse(api, 429, 'rate_limit_error', message, { 'retry-after': String(admitted.retryAfter) });
  }

  /** Settles the reservation with the real cost, writes the usage record, and stores the turn. */
  const finish = async (status: number, usage: Usage, complete: boolean, reply: Reply | null = null, extraMicro = 0): Promise<void> => {
    const cost = costMicro(usage, model) + extraMicro;
    await quota.commit(requestId, cost);
    await c.env.DB.prepare(
      `INSERT INTO usage (id, user_id, key_id, model_id, endpoint, status, stream, complete,
         input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_micro, duration_ms, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        requestId, user.id, keyId, model.id, api, status, stream ? 1 : 0, complete ? 1 : 0,
        usage.input, usage.output, usage.cacheRead, usage.cacheWrite, cost, Date.now() - started, started,
      )
      .run();

    if (conversationId !== null && status >= 200 && status < 300) {
      await saveTurn(c.env.DB, {
        userId: user.id, conversationId, api, modelId: model.id, requestId,
        bucket: c.env.FILES, storageLimit: user.storage_limit_bytes,
        system: api === 'messages' ? body.system : undefined,
        messages: body.messages, reply, usage, cost, complete, now: started,
      }).catch((e) => console.error('conversation save failed', requestId, e));
    }
  };
  const settle = (status: number, usage: Usage, complete: boolean, reply: Reply | null = null) =>
    c.executionCtx.waitUntil(finish(status, usage, complete, reply).catch((e) => console.error('settle failed', requestId, e)));

  // Aborting this ends the vendor call, which is how a client's Stop reaches the model.
  const vendorCall = new AbortController();

  if (image) {
    // One call to the image endpoint; the picture goes back in the chat format.
    const created = Math.floor(started / 1000);
    const encoder = new TextEncoder();
    let out!: ReadableStreamDefaultController<Uint8Array>;
    let gone = false;
    const readable = new ReadableStream<Uint8Array>({
      start(controller) {
        out = controller;
      },
      cancel() {
        gone = true;
        vendorCall.abort();
      },
    });
    const send = (text: string) => {
      if (gone) return;
      try {
        out.enqueue(encoder.encode(text));
      } catch {
        gone = true;
        vendorCall.abort();
      }
    };
    const chunk = (delta: Record<string, any>, finishReason: string | null = null) =>
      `data: ${JSON.stringify({ id: requestId, object: 'chat.completion.chunk', created, model: model.id, choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`;

    const make = async (): Promise<{ status: number; usage: Usage; reply: Reply | null; error?: string }> => {
      const upstream = await fetch(upstreamUrl(c.env, 'openai', 'images'), {
        method: 'POST',
        signal: vendorCall.signal,
        headers: upstreamHeaders(c.env, 'openai', c.req.raw.headers),
        body: JSON.stringify({ model: outgoing.model, prompt: imagePrompt, n: 1, safety_identifier: outgoing.safety_identifier }),
      });
      const answer: any = await upstream.json().catch(() => null);
      const data = answer?.data?.[0]?.b64_json;
      if (!upstream.ok || typeof data !== 'string') {
        const message = typeof answer?.error?.message === 'string' ? answer.error.message : 'The image could not be created.';
        return { status: upstream.ok ? 502 : upstream.status, usage: ZERO_USAGE, reply: null, error: message };
      }
      const usage: Usage = { ...ZERO_USAGE, input: Number(answer.usage?.input_tokens) || 0, output: Number(answer.usage?.output_tokens) || 0 };
      const url = `data:image/${typeof answer.output_format === 'string' ? answer.output_format : 'png'};base64,${data}`;
      const message = { role: 'assistant', content: '', images: [{ type: 'image_url', image_url: { url } }] };
      return { status: 200, usage, reply: { message, vendorId: null, model: typeof answer.model === 'string' ? answer.model : null, stopReason: 'stop' } };
    };

    if (!stream) {
      const made = await make().catch(() => ({ status: 502, usage: ZERO_USAGE, reply: null, error: 'The image could not be created.' }));
      settle(made.status, made.usage, made.status === 200, conversationId !== null ? made.reply : null);
      if (!made.reply) return errorResponse(api, made.status, 'api_error', made.error ?? 'The image could not be created.');
      return c.json({
        id: requestId, object: 'chat.completion', created, model: model.id,
        choices: [{ index: 0, message: made.reply.message, finish_reason: 'stop' }],
        usage: { prompt_tokens: made.usage.input, completion_tokens: made.usage.output, total_tokens: made.usage.input + made.usage.output },
      }, 200, { 'x-tollgate-request-id': requestId });
    }

    c.executionCtx.waitUntil(
      (async () => {
        send(chunk({ role: 'assistant', content: '' }) + chunk({ tollgate_status: 'drawing' }));
        // Nothing arrives while the picture is made: keep the connection open, and notice a client that left.
        const keepAlive = setInterval(() => send(': keep-alive\n\n'), 1000);
        let made: Awaited<ReturnType<typeof make>>;
        try {
          made = await make();
        } catch {
          made = { status: 502, usage: ZERO_USAGE, reply: null, error: 'The image could not be created.' };
        }
        clearInterval(keepAlive);
        if (made.reply) {
          send(chunk({ images: made.reply.message.images }) + chunk({}, 'stop'));
          if (callerWantsUsage) {
            const usage = { prompt_tokens: made.usage.input, completion_tokens: made.usage.output, total_tokens: made.usage.input + made.usage.output };
            send(`data: ${JSON.stringify({ id: requestId, object: 'chat.completion.chunk', created, model: model.id, choices: [], usage })}\n\n`);
          }
        } else if (!gone) {
          send(`data: ${JSON.stringify({ error: { message: made.error, type: 'api_error', param: null, code: 'api_error' } })}\n\n`);
        }
        send('data: [DONE]\n\n');
        await finish(made.status, made.usage, made.status === 200 && !gone, conversationId !== null && !gone ? made.reply : null).catch((e) => console.error('settle failed', requestId, e));
        try {
          out.close();
        } catch {
          // already closed by the client leaving
        }
      })(),
    );
    const headers = new Headers({ 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'x-tollgate-request-id': requestId });
    if (conversationId !== null) headers.set(CONVERSATION_HEADER, conversationId);
    return new Response(readable, { headers });
  }

  if (research && model.provider === 'openai') {
    // OpenAI offers web search on its Responses API: ask there, answer in the chat format.
    const encoder = new TextEncoder();
    let out!: ReadableStreamDefaultController<Uint8Array>;
    let gone = false;
    const readable = new ReadableStream<Uint8Array>({
      start(controller) {
        out = controller;
      },
      cancel() {
        gone = true;
        vendorCall.abort();
      },
    });
    const send = (bytes: Uint8Array) => {
      if (gone || !bytes.length) return;
      try {
        out.enqueue(bytes);
      } catch {
        gone = true;
        vendorCall.abort();
      }
    };
    const turn = new ResearchStream(callerWantsUsage, Math.floor(started / 1000), requestId);

    c.executionCtx.waitUntil(
      (async () => {
        let status = 200;
        // Searches can take a while with nothing to send: keep the connection open, and notice a client that left.
        const keepAlive = setInterval(() => send(encoder.encode(': keep-alive\n\n')), 1000);
        try {
          const upstream = await fetch(upstreamUrl(c.env, 'openai', 'responses'), {
            method: 'POST',
            signal: vendorCall.signal,
            headers: upstreamHeaders(c.env, 'openai', c.req.raw.headers),
            body: JSON.stringify(toResponsesRequest(outgoing)),
          });
          if (!upstream.ok || !upstream.body) {
            status = upstream.status;
            const answer: any = await upstream.json().catch(() => null);
            const message = typeof answer?.error?.message === 'string' ? answer.error.message : 'The research could not be completed.';
            send(encoder.encode(`data: ${JSON.stringify({ error: { message, type: 'api_error', param: null, code: 'api_error' } })}\n\n`));
          } else {
            const reader = upstream.body.getReader();
            for (;;) {
              const { done, value } = await reader.read();
              if (done || gone) break;
              send(turn.push(value));
            }
            if (turn.failed) status = 502;
          }
        } catch (e) {
          if (!gone && !vendorCall.signal.aborted) {
            console.error('research failed', requestId, e);
            status = 502;
            send(encoder.encode(`data: ${JSON.stringify({ error: { message: 'The research could not be completed. Please try again.', type: 'api_error', param: null, code: 'api_error' } })}\n\n`));
          }
        } finally {
          clearInterval(keepAlive);
          send(turn.end());
          const reply = conversationId !== null && status === 200 ? turn.reply() : null;
          await finish(status, turn.usage(), turn.complete && !gone, reply, turn.searches * WEB_SEARCH_MICRO).catch((e) => console.error('settle failed', requestId, e));
          try {
            out.close();
          } catch {
            // already closed by the client leaving
          }
        }
      })(),
    );
    const headers = new Headers({ 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'x-tollgate-request-id': requestId });
    if (conversationId !== null) headers.set(CONVERSATION_HEADER, conversationId);
    return new Response(readable, { headers });
  }

  if (jobFiles || research) {
    const files = jobFiles ?? [];
    // The response body. `cancel` runs as soon as the client goes away, which
    // ends the vendor call at once instead of when the next piece is written.
    let out!: ReadableStreamDefaultController<Uint8Array>;
    let gone = false;
    const readable = new ReadableStream<Uint8Array>({
      start(controller) {
        out = controller;
      },
      cancel() {
        gone = true;
        vendorCall.abort();
      },
    });
    const chat = new ChatStream(callerWantsUsage, Math.floor(started / 1000), true);
    const encoder = new TextEncoder();

    c.executionCtx.waitUntil(
      (async () => {
        const uploaded: string[] = [];
        const produced: string[] = [];
        const total: Usage = { ...ZERO_USAGE };
        const results: JobFile[] = [];
        const sources = new Sources();
        let searches = 0;
        let complete = true;
        let status = 200;
        const send = async (bytes: Uint8Array) => {
          if (gone || !bytes.length) return;
          try {
            out.enqueue(bytes);
          } catch {
            gone = true;
            vendorCall.abort();
          }
        };
        // While code runs there may be nothing to send for a long time. A keep-alive
        // line every second keeps the connection open, and is also how a client
        // that has left gets noticed (a write fails), so the vendor is stopped.
        const keepAlive = setInterval(() => void send(encoder.encode(': keep-alive\n\n')), 1000);
        const problem = (message: string) => send(encoder.encode(`data: ${JSON.stringify({ error: { message, type: 'api_error', param: null, code: 'api_error' } })}\n\n`));

        try {
          for (const file of files) uploaded.push(await uploadJobFile(c.env, file));
          const request: Record<string, any> = {
            ...outgoing,
            stream: true,
            tools: [...(jobFiles ? [CODE_EXECUTION_TOOL] : []), ...(research ? [WEB_SEARCH_TOOL] : [])],
            system: [outgoing.system, jobFiles ? JOB_INSTRUCTIONS : null, research ? RESEARCH_INSTRUCTIONS : null].filter(Boolean).join('\n\n'),
            messages: [...outgoing.messages],
          };
          const ask = request.messages.at(-1);
          if (uploaded.length) request.messages[request.messages.length - 1] = { ...ask, content: [...ask.content, ...uploaded.map((id) => ({ type: 'container_upload', file_id: id }))] };
          const headers = upstreamHeaders(c.env, 'anthropic', c.req.raw.headers);
          headers.set('anthropic-version', JOB_API_VERSION);

          for (let round = 0; round < MAX_JOB_ROUNDS && !gone; round++) {
            const upstream = await fetch(upstreamUrl(c.env, 'anthropic', 'messages'), { method: 'POST', signal: vendorCall.signal, headers, body: JSON.stringify(request) });
            if (!upstream.ok || !upstream.body) {
              status = upstream.status;
              await send(encoder.encode(`data: ${fromAnthropicError(await upstream.text())}\n\n`));
              break;
            }
            // Keep what this call returned: a paused turn is continued by sending it back.
            const blocks = new ReplyCollector('messages');
            let stop: string | null = null;
            let searched = 0;
            const meter = new StreamMeter('messages', (event) => {
              blocks.event(event);
              sources.event(event);
              const count = event.usage?.server_tool_use?.web_search_requests;
              if (typeof count === 'number') searched = count;
              const container = event.message?.container?.id ?? event.delta?.container?.id ?? event.container?.id;
              if (typeof container === 'string') request.container = container;
              if (event.type === 'message_delta' && event.delta?.stop_reason) stop = event.delta.stop_reason;
              if (event.type === 'content_block_start') produced.push(...producedFileIds(event.content_block));
            });
            const reader = upstream.body.getReader();
            for (;;) {
              const { done, value } = await reader.read();
              if (done) break;
              meter.push(value);
              await send(chat.push(value));
              if (gone) break;
            }
            const used = meter.result();
            total.input += used.usage.input;
            total.output += used.usage.output;
            total.cacheRead += used.usage.cacheRead;
            total.cacheWrite += used.usage.cacheWrite;
            complete &&= used.complete;
            searches += searched;
            if (stop !== 'pause_turn') break;
            request.messages = [...request.messages, { role: 'assistant', content: blocks.result()?.message.content ?? [] }];
          }

          if (!gone && status === 200) {
            for (const id of new Set(produced)) {
              const file = await fetchJobFile(c.env, id);
              if (file) results.push(file);
            }
            // Sources must be shown with an answer built on web results.
            if (sources.list().length) await send(chat.custom({ sources: sources.list() }));
            if (results.length) await send(chat.custom({ files: results.map((f) => ({ name: f.name, type: f.type, data: encode(f.bytes) })) }));
          }
        } catch (e) {
          if (!gone && !vendorCall.signal.aborted) {
            console.error('tool run failed', requestId, e);
            status = 502;
            await problem(jobFiles ? 'The files could not be processed. Please try again.' : 'The research could not be completed. Please try again.');
          }
          complete = false;
        } finally {
          clearInterval(keepAlive);
          await send(chat.end());
          // Nothing is left at the vendor: inputs and outputs go, whatever happened above.
          await deleteJobFiles(c.env, [...uploaded, ...produced]);
          const reply = conversationId !== null ? chat.reply() : null;
          if (reply && results.length) reply.outputs = results;
          if (reply && sources.list().length) reply.sources = sources.list();
          await finish(status, total, complete && !gone, reply, searches * WEB_SEARCH_MICRO).catch((e) => console.error('settle failed', requestId, e));
          try {
            out.close();
          } catch {
            // already closed by the client leaving
          }
        }
      })(),
    );

    const headers = new Headers({ 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'x-tollgate-request-id': requestId });
    if (conversationId !== null) headers.set(CONVERSATION_HEADER, conversationId);
    return new Response(readable, { headers });
  }

  let upstream: Response;
  try {
    upstream = await fetch(upstreamUrl(c.env, model.provider, wire), {
      method: 'POST',
      signal: vendorCall.signal,
      headers: upstreamHeaders(c.env, model.provider, c.req.raw.headers),
      body: JSON.stringify(outgoing),
    });
  } catch (e) {
    console.error('upstream unreachable', requestId, e);
    settle(0, ZERO_USAGE, true);
    return errorResponse(api, 502, 'api_error', 'The upstream provider could not be reached.');
  }

  const headers = passBack(upstream.headers, requestId);
  if (conversationId !== null) headers.set(CONVERSATION_HEADER, conversationId);

  if (!upstream.ok) {
    settle(upstream.status, ZERO_USAGE, true);
    if (translate) return new Response(fromAnthropicError(await upstream.text()), { status: upstream.status, headers });
    return new Response(upstream.body, { status: upstream.status, headers });
  }

  if (upstream.body && (upstream.headers.get('content-type') ?? '').includes('text/event-stream')) {
    // The stream is passed through (translated on the way, for Claude on the
    // chat endpoint) and read for the vendor's usage report and, if the
    // conversation is stored, the reply.
    //
    // If the client goes away (Stop in an app, a closed tab, a dropped
    // connection), the vendor call is ended too, so the model stops generating
    // and stops costing. The vendor's final usage report never arrives then:
    // what was received is charged, with output (and, where the vendor had not
    // reported it yet, input) estimated, and the record marked incomplete.
    const reader = upstream.body.getReader();
    const chat = translate ? new ChatStream(callerWantsUsage, Math.floor(started / 1000)) : null;
    const collector = conversationId !== null && !chat ? new ReplyCollector(api) : null;
    const meter = new StreamMeter(wire, collector ? (event) => collector.event(event) : undefined);

    let settled = false;
    let release!: () => void;
    c.executionCtx.waitUntil(new Promise<void>((resolve) => (release = resolve)));
    const settleStream = async () => {
      if (settled) return;
      settled = true;
      const { usage, complete } = meter.result();
      if (!complete && !usage.input && !usage.cacheRead && !usage.cacheWrite) usage.input = inputEstimate;
      const reply = chat ? (conversationId !== null ? chat.reply() : null) : (collector?.result() ?? null);
      await finish(upstream.status, usage, complete, reply).catch((e) => console.error('settle failed', requestId, e));
      release();
    };

    const passThrough = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            meter.push(value);
            const out = chat ? chat.push(value) : value;
            if (out.length) {
              controller.enqueue(out);
              return;
            }
            // Nothing to send for this piece (a keep-alive, say): read on.
          }
          const tail = chat?.end();
          if (tail?.length) controller.enqueue(tail);
          controller.close();
        } catch (e) {
          console.error('stream read failed', requestId, e);
          controller.error(e);
        }
        await settleStream();
      },
      async cancel() {
        vendorCall.abort();
        await reader.cancel().catch(() => {});
        await settleStream();
      },
    });
    return new Response(passThrough, { status: upstream.status, headers });
  }

  let text = await upstream.text();
  let usage: Usage | null = null;
  let reply: Reply | null = null;
  try {
    const parsed = JSON.parse(text);
    usage = usageFromBody(wire, parsed);
    if (translate) {
      const answer = fromAnthropicResponse(parsed, Math.floor(started / 1000));
      text = JSON.stringify(answer.completion);
      if (conversationId !== null) reply = answer.reply;
    } else if (conversationId !== null) {
      reply = replyFromBody(api, parsed);
    }
  } catch {
    // Not JSON: leave usage and reply unknown.
  }
  settle(upstream.status, usage ?? ZERO_USAGE, usage !== null, reply);
  return new Response(text, { status: upstream.status, headers });
}

/** Anthropic token counting: checked like a request, but free and not metered. */
export async function countTokens(c: Ctx): Promise<Response> {
  const prepared = await prepare(c, 'messages');
  if (prepared instanceof Response) return prepared;
  const { body, model } = prepared;
  try {
    const upstream = await fetch(upstreamUrl(c.env, model.provider, 'count_tokens'), {
      method: 'POST',
      headers: upstreamHeaders(c.env, model.provider, c.req.raw.headers),
      body: JSON.stringify(body),
    });
    return new Response(upstream.body, { status: upstream.status, headers: passBack(upstream.headers, newId('req')) });
  } catch {
    return errorResponse('messages', 502, 'api_error', 'The upstream provider could not be reached.');
  }
}
