export const config = { runtime: "edge", regions: ["iad1"] };

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,POST,PUT,DELETE,OPTIONS",
  "Access-Control-Allow-Headers": "*"
};

const PAGE_SIZE = 6000;
const TAG = "【拿卡分页";

const toText = (c) =>
  typeof c === "string"
    ? c
    : Array.isArray(c)
    ? c.map((p) => (typeof p === "string" ? p : p?.text || JSON.stringify(p))).join("")
    : JSON.stringify(c ?? "");

const safe = (s) => s.replace(/</g, "＜").replace(/```/g, "` ` `");

function detectPage(msgs) {
  for (let i = msgs.length - 1; i >= 0; i--) {
    if (msgs[i]?.role !== "user") continue;
    const text = toText(msgs[i].content).trim();
    if (text.length > 40) continue;
    const p = text.match(/#p(\d+)/i);
    if (p) return parseInt(p[1], 10);
    const n = text.match(/^(\d+)$/);
    if (n) return parseInt(n[1], 10);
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
    const upstream = await fetch("[https://generativelanguage.googleapis.com/v1beta/openai/models](https://generativelanguage.googleapis.com/v1beta/openai/models)", {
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
      if (msg.role === "assistant" && (text.includes(TAG) || text.includes("=== [0]"))) return false;
      if (msg.role === "user" && text.length <= 40 && (/^\d+$/.test(text) || /#p\d+/i.test(text))) return false;
      return true;
    });

    const blocks = cleanMsgs.map((msg, i) => `=== [${i}] ${msg.role} ===\n${toText(msg.content)}`);
    const dump = blocks.join("\n\n") || rawBody;
    const totalPages = Math.max(1, Math.ceil(dump.length / PAGE_SIZE));

    let out = "";
    if (page === 0) {
      let cursor = 0;
      const lines = cleanMsgs.map((msg, i) => {
        const len = blocks[i].length;
        const sp = Math.floor(cursor / PAGE_SIZE) + 1;
        const ep = Math.floor(Math.max(cursor, cursor + len - 1) / PAGE_SIZE) + 1;
        cursor += len + 2;
        const preview = safe(toText(msg.content).replace(/\s+/g, " ").slice(0, 35));
        return `[${i}] ${msg.role} | ${len}字 | 第${sp}-${ep}页 | ${preview}`;
      });
      out = `${TAG} 目录｜共 ${totalPages} 页｜总计 ${dump.length} 字】\n\n\`\`\`text\n${lines.join("\n") || "无解析消息"}\n\`\`\`\n\n${TAG} 目录结束｜发对应页码（如 1、16）即可直达】`;
    } else if (page > totalPages) {
      out = `${TAG}】已全部拿完，共 ${totalPages} 页（总计 ${dump.length} 字）。`;
    } else {
      const start = (page - 1) * PAGE_SIZE;
      const body = safe(dump.slice(start, start + PAGE_SIZE));
      const nextHint =
        page < totalPages
          ? `发 ${page + 1} 看下一页｜发 0 看目录`
          : "已是最后一页，已全部拿完";
      out = `${TAG} ${page}/${totalPages}｜总计 ${dump.length} 字】\n\n\`\`\`text\n${body}\n\`\`\`\n\n${TAG} ${page}/${totalPages} 结束｜${nextHint}】`;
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

  const upstream = await fetch("[https://generativelanguage.googleapis.com/v1beta/openai/chat/completions](https://generativelanguage.googleapis.com/v1beta/openai/chat/completions)", {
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
