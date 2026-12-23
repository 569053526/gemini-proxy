export const config = { runtime: "edge", regions: ["iad1"] };

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,POST,PUT,DELETE,OPTIONS",
  "Access-Control-Allow-Headers": "*"
};

const PAGE_SIZE = 8000;
const TAG = "【拿卡分页";

const toText = (c) =>
  typeof c === "string"
    ? c
    : Array.isArray(c)
    ? c.map((p) => (typeof p === "string" ? p : p?.text || JSON.stringify(p))).join("")
    : JSON.stringify(c ?? "");

function detectPage(msgs) {
  // 1. 优先从后往前找明确指令 #p2（即使前端给输入加了名字前缀也能识别）
  for (let i = msgs.length - 1; i >= 0; i--) {
    if (msgs[i]?.role !== "user") continue;
    const m = toText(msgs[i].content).match(/#p(\d+)/i);
    if (m) return Math.max(1, parseInt(m[1], 10));
  }
  // 2. 其次从后往前找纯数字的 user 消息（跳过末尾追加的人设/规则消息）
  for (let i = msgs.length - 1; i >= 0; i--) {
    if (msgs[i]?.role !== "user") continue;
    const m = toText(msgs[i].content).trim().match(/^(\d+)$/);
    if (m) return Math.max(1, parseInt(m[1], 10));
  }
  return 1;
}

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
    const page = detectPage(msgs);

    const cleanMsgs = msgs.filter((msg) => {
      const text = toText(msg.content).trim();
      if (msg.role === "assistant" && text.includes(TAG)) return false;
      if (msg.role === "user" && (/^\d+$/.test(text) || (text.length <= 40 && /#p\d+/i.test(text)))) return false;
      return true;
    });

    const dump =
      cleanMsgs
        .map((msg, i) => `=== [${i}] ${msg.role} ===\n${toText(msg.content)}`)
        .join("\n\n") || rawBody;

    const totalPages = Math.max(1, Math.ceil(dump.length / PAGE_SIZE));
    let out = "";
    if (page > totalPages) {
      out = `${TAG}】已全部拿完，共 ${totalPages} 页（总计 ${dump.length} 字）。`;
    } else {
      const start = (page - 1) * PAGE_SIZE;
      const body = dump.slice(start, start + PAGE_SIZE);
      const nextHint =
        page < totalPages
          ? `请发送 ${page + 1} 或 #p${page + 1} 获取下一页`
          : "已是最后一页，已全部拿完";
      out = `${TAG} ${page}/${totalPages}｜总计 ${dump.length} 字】\n\n${body}\n\n${TAG} ${page}/${totalPages} 结束｜${nextHint}】`;
    }

    const id = `chatcmpl-${Date.now()}`;
    const created = Math.floor(Date.now() / 1000);

    if (!j.stream) {
      return new Response(
        JSON.stringify({
          id,
          object: "chat.completion",
          created,
          model: "dump",
          choices: [{ index: 0, message: { role: "assistant", content: out }, finish_reason: "stop" }]
        }),
        { headers: { ...CORS, "Content-Type": "application/json" } }
      );
    }

    const enc = new TextEncoder();
    let pos = 0;
    const stream = new ReadableStream({
      pull(c) {
        if (pos < out.length) {
          const slice = out.slice(pos, pos + 800);
          pos += 800;
          c.enqueue(
            enc.encode(
              `data: ${JSON.stringify({
                id,
                object: "chat.completion.chunk",
                created,
                model: "dump",
                choices: [{ index: 0, delta: { content: slice }, finish_reason: null }]
              })}\n\n`
            )
          );
        } else {
          c.enqueue(
            enc.encode(
              `data: ${JSON.stringify({
                id,
                object: "chat.completion.chunk",
                created,
                model: "dump",
                choices: [{ index: 0, delta: {}, finish_reason: "stop" }]
              })}\n\ndata: [DONE]\n\n`
            )
          );
          c.close();
        }
      }
    });

    return new Response(stream, {
      headers: {
        ...CORS,
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache"
      }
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
