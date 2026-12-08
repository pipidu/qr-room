# qr-room 产品与协议（v1 骨架）

## 房间规则

- **房间码**：10 位 Crockford Base32；即 Durable Object 名（`getByName(code)`）。
- **邀请链接**：`/r/{code}`。
- **角色**：创建者默认发送端，加入者默认接收端；同时仅 **1** 个活跃发送端（CAS）。
- **连接软上限**：32 / 房。
- **寿命**：创建后绝对 **2 小时**；无业务活动 **30 分钟** 空闲过期（`setAlarm`）。
- **内容**：不写外部库；DO 内最多保留最近 1 条成功广播的 payload，关房即删。
- **无账号**。

## WebSocket

- 路径：`/ws?room={code}&role=sender|receiver`
- Hibernation：`acceptWebSocket` + `serializeAttachment({ clientId, role })`
- 心跳：应用层字符串 `ping` → 自动 `pong`

## Payload

- UTF-8 字符串，最大 **2048** 字节；超限 `error:payload_too_large`。
- 服务端对相同内容 **3s** 去重（`scan_dup`）；`force: true` 可绕过一次。
- **禁止**在日志中打印 payload 全文。

## 限制与限流（C3）

- **帧大小**：原始 WS 文本帧 ≤ 8 KiB，超限 `error:frame_too_large`；二进制帧 `error:bad_message`。
- **字段校验**（严格）：
  - `hello`：`clientId` 非空字符串 ≤128，`role` ∈ {sender, receiver}，`name` 可选字符串（截断 64）。
  - `scan`：`payload` 字符串，`clientMsgId` 非空字符串 ≤128，`scannedAt` 可选有限数字，`force` 可选布尔。
  - `role_claim`：`role` ∈ {sender, receiver}。
  - 其他 type / 非法 JSON → `error:bad_message`。
- **payload**：UTF-8 ≤ 2048 字节 → 否则 `error:payload_too_large`，不广播。
- **去重**：DO 存储 `sha256(payload) → lastBroadcastAt`（可多条，窗口外自动清理）；3s 内同内容 → `scan_dup`（带 `clientMsgId`）；`force: true` 绕过一次，但仍计入速率。
- **房间速率**：每房 ≤5 条/秒业务消息（scan + role_claim；hello 不计）→ `error:rate_limited`。内存计数，休眠后重置（只会放宽）。
- **入口速率**：Worker 按 IP 滑动窗口 ≤30 次/分钟，作用于 join 与 WS 升级 → HTTP 429。**限制**：isolate 内存，重启清空、跨 isolate 不共享。
- **日志白名单**：`src/log.ts` 只输出 `{ event, roomPrefix, msgType, bytes, code }`；`roomPrefix` = 房间码前 4 位 + sha256 前 8 hex，不记完整房间码，不记 payload。

## 前端（C4）

- 房间页移动优先；角色切换按钮发送 `role_claim`，显示 grant/deny。
- 模拟发送框：`scan` 带 UUID `clientMsgId`；「强制再发」带 `force: true`；前端同内容 1.5s 节流。
- 接收区 payload 只用 `textContent` 渲染；二维码大图（C6）已接入：本机 `qrcode` 生成。发送端摄像头扫码（C5）已接入：`barcode-detector`。
- 断线轻量重连（指数退避，最多 5 次）；同一 `clientId` 重连时服务端替换旧连接并保留其发送端角色。
- 房间只由 `POST /api/rooms` 创建；WS 升级对不存在的房间返回 404，不懒创建。
- 关房接口 v1 无鉴权：知道房间码即可关房。

