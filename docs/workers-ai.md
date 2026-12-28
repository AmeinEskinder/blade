---
title: Workers AI
description: An ai binding that calls an inference endpoint of your choice.
group: Use
order: 8
---

Add `"ai": { "binding": "AI" }` to the Worker's `wrangler.json`. Set `BLADE_AI_TOKEN` in the environment of
`blade serve` on each node. Keep it out of the app and its config. For [Workers AI REST](https://developers.cloudflare.com/workers-ai/get-started/rest-api/), give the URL up to `/ai/run`:

```sh
blade serve ./app --ai-endpoint "https://api.cloudflare.com/client/v4/accounts/$ACCOUNT_ID/ai/run"
```

```js
const answer = await env.AI.run("@cf/meta/llama-3.1-8b-instruct", { prompt: "What is a Durable Object?" });
```

BLADE appends the model to a URL ending in `/ai/run`, posts the inputs and unwraps the JSON `result`. For an
OpenAI-compatible server, give the full endpoint, such as `http://127.0.0.1:8080/v1/chat/completions`. BLADE posts the
inputs with a `model` field and returns the server's JSON. Use the inputs that server accepts, such as `messages`.
The token is optional for a local server. Only use a trusted endpoint and use HTTPS outside localhost.

Binary and event-stream replies are `ReadableStream`s. Pass `{ returnRawResponse: true }` as the third argument
for the whole response. This binding grants no ordinary `fetch` access. `blade deploy` ships the declaration alone.
For a Worker implementing workerd's AI fetcher protocol, add `"service": "name"` inside `ai`. That Worker handles
`run`, `models` and `toMarkdown` locally without the endpoint or token.
