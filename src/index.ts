import { generateRoomCode, isValidRoomCode, normalizeRoomCode } from "./codes";
import { Room } from "./room";
import { ABSOLUTE_TTL_MS } from "./types";

export { Room };

function json(data: unknown, status = 200): Response {
  return Response.json(data, {
    status,
    headers: {
      "access-control-allow-origin": "*",
      "cache-control": "no-store",
    },
  });
}

function corsPreflight(): Response {
  return new Response(null, {
    status: 204,
    headers: {
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "GET,POST,OPTIONS",
      "access-control-allow-headers": "content-type",
    },
  });
}

async function createRoom(env: Env, request: Request): Promise<Response> {
  const code = generateRoomCode();
  const stub = env.ROOM.getByName(code);
  const createdAt = Date.now();
  const initRes = await stub.fetch(
    new Request("https://room.internal/internal/init", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code, createdAt }),
    }),
  );
  if (!initRes.ok) {
    return json({ error: "init_failed" }, 500);
  }
  const host = new URL(request.url).origin;
  const expiresAt = createdAt + ABSOLUTE_TTL_MS;
  return json({
    code,
    url: `${host}/r/${code}`,
    expiresAt,
    expiresAtAbsolute: expiresAt,
  });
}

async function joinRoom(env: Env, body: { code?: string }): Promise<Response> {
  const code = normalizeRoomCode(body.code ?? "");
  if (!isValidRoomCode(code)) {
    return json({ error: "invalid_code" }, 400);
  }
  const stub = env.ROOM.getByName(code);
  const statusRes = await stub.fetch(
    new Request("https://room.internal/internal/status", { method: "GET" }),
  );
  if (statusRes.status === 404) {
    return json({ error: "not_found" }, 404);
  }
  if (statusRes.status === 410) {
    return json({ error: "closed" }, 410);
  }
  const data = (await statusRes.json()) as Record<string, unknown>;
  return json({ ok: true, ...data });
}

async function closeRoom(env: Env, body: { code?: string }): Promise<Response> {
  const code = normalizeRoomCode(body.code ?? "");
  if (!isValidRoomCode(code)) {
    return json({ error: "invalid_code" }, 400);
  }
  const stub = env.ROOM.getByName(code);
  const res = await stub.fetch(
    new Request("https://room.internal/internal/close", { method: "POST" }),
  );
  if (!res.ok) {
    return json({ error: "close_failed" }, 500);
  }
  return json({ ok: true, closed: true, code });
}

async function handleApi(
  request: Request,
  env: Env,
  path: string,
): Promise<Response> {
  if (request.method === "OPTIONS") return corsPreflight();

  if (path === "/api/health" && request.method === "GET") {
    return json({ ok: true, name: "qr-room" });
  }

  if (path === "/api/rooms" && request.method === "POST") {
    return createRoom(env, request);
  }

  if (path === "/api/rooms/join" && request.method === "POST") {
    const body = (await request.json().catch(() => ({}))) as { code?: string };
    return joinRoom(env, body);
  }

  // POST /api/rooms/{code}/close  OR  POST /api/rooms/close with body
  if (path === "/api/rooms/close" && request.method === "POST") {
    const body = (await request.json().catch(() => ({}))) as { code?: string };
    return closeRoom(env, body);
  }

  const closeMatch = path.match(/^\/api\/rooms\/([0-9A-HJKMNP-TV-Z]{10})\/close$/i);
  if (closeMatch && request.method === "POST") {
    return closeRoom(env, { code: closeMatch[1] });
  }

  // GET join check: /api/rooms/{code}
  const getMatch = path.match(/^\/api\/rooms\/([0-9A-HJKMNP-TV-Z]{10})$/i);
  if (getMatch && request.method === "GET") {
    return joinRoom(env, { code: getMatch[1] });
  }

  return json({ error: "not_found" }, 404);
}

async function handleWs(request: Request, env: Env): Promise<Response> {
  if (request.method !== "GET") {
    return new Response("Method not allowed", { status: 405 });
  }
  const upgrade = request.headers.get("Upgrade");
  if (!upgrade || upgrade.toLowerCase() !== "websocket") {
    return new Response("Expected Upgrade: websocket", { status: 426 });
  }
  const url = new URL(request.url);
  const room = normalizeRoomCode(url.searchParams.get("room") ?? "");
  if (!isValidRoomCode(room)) {
    return new Response("Invalid room code", { status: 400 });
  }
  // Soft existence check
  const stub = env.ROOM.getByName(room);
  const statusRes = await stub.fetch(
    new Request("https://room.internal/internal/status", { method: "GET" }),
  );
  if (statusRes.status === 410) {
    return new Response("Room closed or expired", { status: 410 });
  }
  // Forward upgrade to DO (404 on status means not inited yet — still allow,
  // DO will lazy-init; prefer create-first flow)
  return stub.fetch(request);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    if (path === "/api/health") {
      return json({ ok: true, name: "qr-room" });
    }

    if (path.startsWith("/api/")) {
      const res = await handleApi(request, env, path);
      const headers = new Headers(res.headers);
      headers.set("access-control-allow-origin", "*");
      return new Response(res.body, { status: res.status, headers });
    }

    if (path === "/ws" || path.startsWith("/ws/")) {
      return handleWs(request, env);
    }

    // Room page: keep /r/{code} in the browser; serve static room UI without
    // following Assets' .html → extensionless redirect (which would drop the code).
    if (/^\/r\/[0-9A-HJKMNP-TV-Z]{10}$/i.test(path)) {
      const assetRes = await env.ASSETS.fetch(
        new Request(new URL("/room", url.origin), request),
      );
      // Assets may 307 /room.html → /room; either way return body at /r/{code}.
      if (assetRes.status >= 300 && assetRes.status < 400) {
        const loc = assetRes.headers.get("Location");
        if (loc) {
          const followed = await env.ASSETS.fetch(
            new Request(new URL(loc, url.origin), request),
          );
          return new Response(followed.body, {
            status: followed.status,
            headers: followed.headers,
          });
        }
      }
      return new Response(assetRes.body, {
        status: assetRes.status === 307 ? 200 : assetRes.status,
        headers: assetRes.headers,
      });
    }

    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;
