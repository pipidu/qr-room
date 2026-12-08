const createBtn = document.getElementById("btn-create");
const createResult = document.getElementById("create-result");
const joinForm = document.getElementById("join-form");
const joinCode = document.getElementById("join-code");
const joinResult = document.getElementById("join-result");

const JOIN_ERRORS = {
  invalid_code: "房间码格式不对（应为 10 位字母数字）",
  not_found: "房间不存在或已过期",
  closed: "房间已关闭或已过期",
  rate_limited: "尝试太频繁，请稍后再试",
};

function show(el, text, kind = "info") {
  el.hidden = false;
  el.textContent = text;
  el.dataset.kind = kind;
}

/** Accept a raw code or a full invite link like https://host/r/CODE. */
function extractCode(raw) {
  const s = String(raw || "").trim();
  const m = s.match(/\/r\/([0-9A-Za-z]{10})(?:[/?#]|$)/);
  const code = m ? m[1] : s;
  return code
    .toUpperCase()
    .replace(/[IL]/g, "1")
    .replace(/O/g, "0")
    .replace(/[\s\-*]/g, "");
}

createBtn?.addEventListener("click", async () => {
  createBtn.disabled = true;
  show(createResult, "创建中…");
  try {
    const res = await fetch("/api/rooms", { method: "POST" });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(JOIN_ERRORS[data.error] || data.error || res.statusText);
    location.href = `/r/${encodeURIComponent(data.code)}?role=sender`;
  } catch (e) {
    show(createResult, `创建失败：${e.message || e}`, "error");
    createBtn.disabled = false;
  }
});

joinForm?.addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const code = extractCode(joinCode?.value);
  if (!/^[0-9A-HJKMNP-TV-Z]{10}$/.test(code)) {
    show(joinResult, JOIN_ERRORS.invalid_code, "error");
    return;
  }
  show(joinResult, "校验中…");
  try {
    const res = await fetch("/api/rooms/join", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(JOIN_ERRORS[data.error] || data.error || res.statusText);
    location.href = `/r/${encodeURIComponent(data.code || code)}?role=receiver`;
  } catch (e) {
    show(joinResult, `加入失败：${e.message || e}`, "error");
  }
});
