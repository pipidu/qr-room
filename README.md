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

## 页面（C4 · D1 线框贴合）

- `/`：H1 品牌「二维码传输」+ H2 说明 → H3 卡片「创建房间」（进入 `/r/{code}?role=sender`）→「或」→ H4 卡片输入房间码「加入房间」（`?role=receiver`）→ H5 提示。输入框按 4-4-2 分组显示，自动大写、去空格/连字符、`O→0`、`I/L→1`，可粘贴整条 `/r/{code}` 链接；不足 10 位时按钮置灰，格式错显示 C17。
- `/r/{code}`：R1 顶栏（返回 / 房间码 4-4-2 / 复制 / 分享）、R2 状态条（连接点、`n / 32 人`、我的角色）、R3 角色分段控件、R6 底部（创建者：关闭房间 + 离开房间；其他人：离开房间）。
  - 态 A 发送端：R4 摄像头预览框 + R5 最近推送 + 折叠的「模拟发送」。
  - 态 B 接收端：R7 大码区 + R8 内容摘要（纯文本、截断/展开、复制）。
- 文案：`public/js/copy.js` 收录 D1 文案表 C01–C30，界面不另造措辞。
- **C16**：发送端空缺（原发送端离开或切回接收端）且自己是接收端时，状态条下方出现横幅「当前没有发送端」+「成为发送端」。
- 「关闭房间」只对创建者显示，依据是创建时写入**当前标签页** `sessionStorage` 的本地标记；换标签页/设备后不显示。关房接口本身 v1 仍无鉴权（见下）。
- 前端模块：`public/js/ws.js`（WS 客户端）、`public/js/room.js`（房间页）、`public/js/app.js`（首页）、`public/js/code.js`（房间码规整）、`public/js/copy.js`（文案）。

## 扫码与生码（C5 / C6）

- **C5 发送端扫码**：`public/js/scanner.js` 封装 npm [`barcode-detector`](https://www.npmjs.com/package/barcode-detector) 3.2.5（浏览器有原生 `BarcodeDetector` 时用原生，否则用 zxing-wasm 3.1.8），只识别 `qr_code`，后置摄像头 `facingMode: { ideal: "environment" }`。
  - **进房不会自动开摄像头**：只有用户在 C01 卡片点「开始扫描」才调用 `getUserMedia`；「暂不开启」保留卡片。
  - 错误态：权限被拒 → C02；无摄像头/被占用 → C03；非安全上下文或浏览器不支持 → C04。
  - 前端同一内容 1.5s 内不重复发送；服务端 3s 去重回 `scan_dup` → 胶囊 C07。识别成功并广播 → 胶囊 C06；约 8s 未识别 → 胶囊 C05。
- **C6 接收端生码**：`public/js/qr-render.js` 用 npm [`qrcode`](https://www.npmjs.com/package/qrcode) 1.5.4 在本机 canvas 生成约 300×300 大码，纠错等级 M，含 4 模块静区。空态 C11；本机生码失败 C10。晚加入者用 `welcome.lastPayload` 直接显示当前码。内容摘要一律 `textContent`，不用 `innerHTML`。
- **前端依赖打包**：两个库以浏览器 ESM 打包后提交在 `public/vendor/`（`barcode-detector.mjs`、`qrcode.mjs`、`zxing_reader.wasm`，附 MIT 许可证于 `public/vendor/licenses/`）。wasm 由同源 `/vendor/zxing_reader.wasm` 提供，不走 jsDelivr CDN。升级依赖后重新生成：

  ```bash
  npm i
  npm run build:vendor
  ```

- **摄像头需要安全上下文**：`getUserMedia` 只在 HTTPS 或 `http://localhost` / `http://127.0.0.1` 下可用。手机通过局域网 IP 的 `http://` 地址访问本地 dev 时无法开摄像头，界面显示 C04。
- **模拟发送**保留作为无摄像头 / 测试通路：发送端页面折叠区「模拟发送」（文本框 + 发送 + 强制再发一次 + 字节计数）。

## 已知限制（v1）

- **关房接口无鉴权**：`POST /api/rooms/close` / `POST /api/rooms/{code}/close` 没有房主校验，知道房间码的人都能关房（房间码≈入房能力）。房主 token 可作为后续可选项。
- **不存在的房间不会被懒创建**：房间只能由 `POST /api/rooms` 创建。对从未创建的合法格式房间码，`POST /api/rooms/join` 与 WS `/ws?room=` 升级都返回 **404**；已关闭/过期返回 **410**。静态页 `/r/{code}` 仍返回 200（页面壳），页面会通过 join 校验显示「房间不存在」或「房间已关闭」。

