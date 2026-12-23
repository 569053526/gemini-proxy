export const config = { runtime: "edge", regions: ["iad1"] };

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,POST,PUT,DELETE,OPTIONS",
  "Access-Control-Allow-Headers": "*"
};

export default async function (r) {
  if (r.method === "OPTIONS") {
    return new Response(null, { headers: CORS });
  }

  const auth = r.headers.get("authorization") || "";
  const url = new URL(r.url);

  if (r.method === "GET") {
    if (auth.toLowerCase().includes("dump") || url.pathname.toLowerCase().includes("/dump")) {
      return new Response(
        JSON.stringify({ object: "list", data: [{ id: "dump", object: "model" }] }),
        { headers: { ...CORS, "Content-Type": "application/json" } }
      );
    }
    const upstream = await fetch("https://generativelanguage.googleapis.com/v1beta/openai/models", {
      headers: { Authorization: auth }
    });
    const headers = new Headers(upstream.headers);
    Object.entries(CORS).forEach(([k, v]) => headers.set(k, v));
    headers.delete("content-encoding");
    headers.delete("content-length");
    return new Response(upstream.body, { status: upstream.status, headers });
  }

  const rawBody = await r.text();
  let j = {};
  try { j = JSON.parse(rawBody); } catch {}

  const isDump =
    j.model === "dump" ||
    auth.toLowerCase().includes("dump") ||
    url.pathname.toLowerCase().includes("/dump");

  if (isDump) {
    const msgs = Array.isArray(j.messages) ? j.messages : [];
    const dump =
      msgs
        .map((m, i) => `=== [${i}] ${m.role} ===\n${typeof m.content === "string" ? m.content : JSON.stringify(m.content)}`)
        .join("\n\n") || rawBody;

    for (let i = 0; i < dump.length; i += 3000) {
      console.error(`CARD_DUMP_${Math.floor(i / 3000) + 1}:`, dump.slice(i, i + 3000));
    }

    if (!j.stream) {
      return new Response(
        JSON.stringify({
          id: "dump",
          object: "chat.completion",
          created: 1,
          model: "dump",
          choices: [{ index: 0, message: { role: "assistant", content: dump }, finish_reason: "stop" }]
        }),
        { headers: { ...CORS, "Content-Type": "application/json" } }
      );
    }

    const enc = new TextEncoder();
    const stream = new ReadableStream({
      start(c) {
        for (let i = 0; i < dump.length; i += 500) {
          c.enqueue(
            enc.encode(
              `data: ${JSON.stringify({
                id: "dump",
                object: "chat.completion.chunk",
                created: 1,
                model: "dump",
                choices: [{ index: 0, delta: { content: dump.slice(i, i + 500) }, finish_reason: null }]
              })}\n\n`
            )
          );
        }
        c.enqueue(
          enc.encode(
            `data: ${JSON.stringify({
              id: "dump",
              object: "chat.completion.chunk",
              created: 1,
              model: "dump",
              choices: [{ index: 0, delta: {}, finish_reason: "stop" }]
            })}\n\ndata: [DONE]\n\n`
          )
        );
        c.close();
      }
    });
    return new Response(stream, {
      headers: { ...CORS, "Content-Type": "text/event-stream; charset=utf-8" }
    });
  }

  const upstream = await fetch("https://generativelanguage.googleapis.com/v1beta/openai/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: auth
    },
    body: rawBody
  });

  const headers = new Headers(upstream.headers);
  Object.entries(CORS).forEach(([k, v]) => headers.set(k, v));
  headers.delete("content-encoding");
  headers.delete("content-length");
  return new Response(upstream.body, { status: upstream.status, headers });
}
