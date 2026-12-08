# qr-room

手机浏览器开房间，扫到二维码后实时推给同房其他人，对方本机再生成同样内容的二维码。**无账号** · Cloudflare Worker + Durable Object（WebSocket Hibernation）。

> 本仓库当前处于骨架 / 房间通路阶段。生产 `wrangler deploy` 需另批；本地只用 `wrangler dev`。

## 本地开发

```bash
npm i
npm run dev
```

- 健康检查：`GET http://127.0.0.1:8787/api/health` → `{ "ok": true, "name": "qr-room" }`
- 首页：`/`
- 建房：`POST /api/rooms` → `{ code, url, expiresAt }`
- 加入校验：`POST /api/rooms/join` body `{ "code" }`
- 关房：`POST /api/rooms/close` body `{ "code" }` 或 `POST /api/rooms/{code}/close`
- WebSocket：`/ws?room={code}&role=sender|receiver`（须 `Upgrade: websocket`）

生成绑定类型（可选）：`npm run types`

## 硬约束

- DO 内必须用 Hibernation：`ctx.acceptWebSocket`，禁止以 `server.accept()` 做主路径。
- 定时只用 `storage.setAlarm`（空闲 30 分钟 / 绝对寿命 2 小时）。
- 密钥与 CF token **不上仓**；日志不打印 payload 内容。
- v1 无 D1 / 无外部内容库。

## 协议摘要

见 [`docs/product.md`](docs/product.md)。客户端文本帧 JSON：

| type | 方向 | 说明 |
|------|------|------|
| `hello` | C→S | `{ clientId, role, name? }` |
| `welcome` | S→C | `{ roomCode, role, peers, lastPayload? }` |
| `peer_join` / `peer_leave` | S→C | 人数变化 |
| `role_grant` / `role_deny` | S→C | 单活跃发送端 |
| `scan` | C→S | `{ payload, clientMsgId, force? }` ≤2048 UTF-8 字节 |
| `qr` | S→C | 广播 |
| `scan_dup` | S→C | 3s 内同内容去重 |
| `error` / `room_closed` | S→C | 错误 / 关房 |
| `ping`/`pong` | auto | `setWebSocketAutoResponse` |

## 目录

```
src/          Worker + Room DO
public/       静态页（首页 / 房间骨架）
docs/         产品与协议说明
wrangler.jsonc
```

## 安全提示

持有房间链接≈可入房。勿传密码、银行卡等敏感信息。房间码为 10 位 Crockford Base32。
