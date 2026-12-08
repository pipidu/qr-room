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

## 限制（C3）

| 项 | 限制 | 超限响应 |
|----|------|----------|
| payload（scan/qr） | UTF-8 ≤ **2048** 字节 | `error: payload_too_large`，不广播 |
| 原始 WS 帧 | ≤ **8 KiB**，仅文本帧 | `error: frame_too_large` / `bad_message` |
| 协议字段 | `hello.clientId`、`scan.clientMsgId` 非空 ≤128 字符；`role` ∈ {sender, receiver} | `error: bad_message` |
| 服务端去重 | 同内容（sha256）**3s** 内不重复广播；`force: true` 绕过一次 | `scan_dup` |
| 房间速率 | 每房 **≤5 条/秒** 业务消息（scan + role_claim） | `error: rate_limited` |
| 入口速率 | 每 IP **≤30 次/分钟**（`POST /api/rooms/join`、`GET /api/rooms/{code}`、`/ws` 升级） | HTTP 429 `rate_limited` |

入口限流存在 Worker isolate 内存中：重启即清空，多 isolate/多机房之间不共享，只用于减缓猜码，不是全局硬配额。

## 页面（C4）

- `/`：创建房间（进入 `/r/{code}?role=sender`）/ 输入房间码或粘贴邀请链接加入（`?role=receiver`）。
- `/r/{code}`：房间页——房间码与邀请链接、连接状态、角色切换（发送端/接收端）、模拟发送框（发送 / 强制再发，前端 1.5s 同内容节流）、最新内容纯文本展示、成员列表、关闭房间。
- 前端模块：`public/js/ws.js`（WS 客户端）、`public/js/room.js`（房间页）、`public/js/app.js`（首页）。

## 已知限制（v1）

- **关房接口无鉴权**：`POST /api/rooms/close` / `POST /api/rooms/{code}/close` 没有房主校验，知道房间码的人都能关房（房间码≈入房能力）。房主 token 可作为后续可选项。
- **不存在的房间不会被懒创建**：房间只能由 `POST /api/rooms` 创建。对从未创建的合法格式房间码，`POST /api/rooms/join` 与 WS `/ws?room=` 升级都返回 **404**；已关闭/过期返回 **410**。静态页 `/r/{code}` 仍返回 200（页面壳），页面会通过 join 校验显示「房间不存在」或「房间已关闭」。

