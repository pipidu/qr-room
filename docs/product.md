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
