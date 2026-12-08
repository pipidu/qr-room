// D1 copy table C01–C30 (/workspace/qr-room-d1-20261208/copy-table.md). Keep wording identical.
// {n} = bytes, {房间码} = 10-char code, {host} = location.host.

export const COPY = {
  C01: { title: "需要使用摄像头", body: "仅在本机取景识别二维码，画面不会上传到服务器。", primary: "开始扫描", secondary: "暂不开启" },
  C02: { title: "摄像头权限已关闭", body: "请在浏览器的网站设置中允许「摄像头」，然后重新加载页面。", primary: "重新加载", secondary: "切换为接收端" },
  C03: { title: "无法打开摄像头", body: "请确认设备有可用的后置摄像头，并关闭正在使用摄像头的其他应用。", primary: "重试", secondary: "切换为接收端" },
  C04: { title: "当前浏览器无法使用摄像头", body: "请用系统浏览器通过 HTTPS 打开本页面。", primary: "切换为接收端", secondary: null },
  C05: { title: "没识别到二维码", body: "请把二维码放进取景框，保持稳定，光线暗时可打开手电筒。" },
  C06: { title: "已推送", body: "同房间的接收端会立即显示这个二维码。" },
  C07: { title: "内容与上次相同，未重复推送", body: "如果需要再发一次，请点「强制再发一次」。", primary: "强制再发一次" },
  C08: { title: "图片里没有识别到二维码", body: "请换一张更清晰、完整的二维码图片。" },
  C09: { title: "二维码内容太长", body: "单次最多传输 2048 字节（本次 {n} 字节），请换一个内容更短的二维码。", primary: "知道了" },
  C10: { title: "无法生成二维码", body: "这段内容太长或格式不支持，可以复制文本查看。", primary: "复制文本" },
  C11: { title: "等待发送端扫码…", body: "发送端扫到二维码后，这里会立即显示同样内容的二维码。" },
  C12: { title: "还没有推送记录", body: "对准二维码即可自动识别并推送。" },
  C13: { title: "发送端已被占用", body: "同时只能有 1 个发送端。请等对方切回接收端后再试。", primary: "知道了" },
  C14: { title: "你已成为发送端", body: "点「开始扫描」打开摄像头。" },
  C15: { title: "你已切换为接收端", body: "发送端扫到的二维码会显示在这里。" },
  C16: { title: "当前没有发送端", body: "你可以切换为发送端来扫码。", primary: "成为发送端" },
  C17: { body: "房间码是 10 位字母和数字，请检查后重新输入。" },
  C18: { title: "找不到这个房间", body: "房间码可能输错了，或房间已经关闭。请向好友确认后重试。", primary: "重新输入", secondary: "返回首页" },
  C19: { title: "房间已过期", body: "房间空闲 30 分钟或创建满 2 小时后会自动关闭。需要的话可以新建一个房间。", primary: "创建新房间", secondary: "返回首页" },
  C20: { title: "房间已关闭", body: "房主已关闭这个房间，里面的内容已被清除。", primary: "创建新房间", secondary: "返回首页" },
  C21: { title: "房间人数已满", body: "每个房间最多 32 人，请等有人离开后再加入。", primary: "返回首页" },
  C22: { title: "操作太频繁", body: "请稍等 {mm:ss} 后再试。", primary: "知道了" },
  C23: { title: "连接已断开，正在重连…", body: "重连后会自动恢复当前二维码。" },
  C24: { title: "已重新连接", body: "" },
  C25: { title: "房间将在 {mm:ss} 后关闭", body: "关闭后内容会被清除，请及时保存需要的内容。" },
  C26: { title: "关闭房间？", body: "关闭后所有成员都会退出，房间内容会被清除，且无法恢复。", primary: "关闭房间", secondary: "取消" },
  C27: { title: "离开房间？", body: "离开后可以凭房间码或链接重新加入（房间未关闭时）。", primary: "离开", secondary: "取消" },
  C28: { title: "已复制", body: "" },
  C29: { title: "复制失败，请长按文字手动复制", body: "" },
  C30: { title: "来和我一起用「二维码传输」", body: "房间码：{房间码}，或打开链接：https://{host}/r/{房间码}" },
};

export function fmt(text, vars = {}) {
  return String(text ?? "").replace(/\{([^}]+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
}
