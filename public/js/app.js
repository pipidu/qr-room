import { COPY } from "./copy.js";
import { groupCode, isValidCode, normalizeCode } from "./code.js";

const createBtn = document.getElementById("btn-create");
const createResult = document.getElementById("create-result");
const joinForm = document.getElementById("join-form");
const joinCode = document.getElementById("join-code");
const joinBtn = document.getElementById("btn-join");
const joinError = document.getElementById("join-error");
const modal = document.getElementById("modal");
const modalTitle = document.getElementById("modal-title");
const modalBody = document.getElementById("modal-body");
const modalPrimary = document.getElementById("modal-primary");
const modalSecondary = document.getElementById("modal-secondary");

function showStatus(el, text, kind = "info") {
  el.hidden = !text;
  el.textContent = text;
  el.dataset.kind = kind;
}

function setFieldError(text) {
  joinError.hidden = !text;
  joinError.textContent = text || "";
  joinCode.setAttribute("aria-invalid", text ? "true" : "false");
}

/** Reformat the input as 4-4-2 while keeping the caret sane. */
function reformatInput({ fromPaste = false } = {}) {
  const raw = joinCode.value;
  const code = normalizeCode(raw).slice(0, 10);
  const grouped = groupCode(code);
  if (grouped !== raw) {
    const atEnd = joinCode.selectionStart === raw.length;
    joinCode.value = grouped;
    if (atEnd || fromPaste) joinCode.setSelectionRange(grouped.length, grouped.length);
  }
  joinBtn.disabled = !isValidCode(code);
  if (code.length < 10) setFieldError("");
  else setFieldError(isValidCode(code) ? "" : COPY.C17.body);
  return code;
}

joinCode.addEventListener("input", () => reformatInput());
joinCode.addEventListener("paste", () => setTimeout(() => reformatInput({ fromPaste: true }), 0));

function openModal(copy, { onPrimary, onSecondary } = {}) {
  modalTitle.textContent = copy.title || "";
  modalBody.textContent = copy.body || "";
  modalPrimary.textContent = copy.primary || "知道了";
  modalSecondary.hidden = !copy.secondary;
  modalSecondary.textContent = copy.secondary || "";
  modalPrimary.onclick = () => {
    modal.close();
    onPrimary?.();
  };
  modalSecondary.onclick = () => {
    modal.close();
    onSecondary?.();
  };
  if (typeof modal.showModal === "function") modal.showModal();
  else modal.setAttribute("open", "");
}

async function createRoomAndEnter() {
  createBtn.disabled = true;
  showStatus(createResult, "创建中…");
  try {
    const res = await fetch("/api/rooms", { method: "POST" });
    const data = await res.json().catch(() => ({}));
    if (res.status === 429) {
      openModal(withRetry(COPY.C22, res), {});
      throw new Error("rate_limited");
    }
    if (!res.ok || !data.code) throw new Error(String(data.error || res.status));
    try {
      // Local-only "creator" hint so the room page can show 关闭房间 for the creator (R6).
      sessionStorage.setItem(`qr-room:creator:${data.code}`, "1");
    } catch {
      /* ignore */
    }
    location.href = `/r/${encodeURIComponent(data.code)}`; // sender intent via sessionStorage creator flag
  } catch (e) {
    if (e.message !== "rate_limited") showStatus(createResult, "创建失败，请稍后再试", "error");
    createBtn.disabled = false;
  }
}

function withRetry(copy, res) {
  const ra = Number(res?.headers?.get?.("retry-after")) || 60;
  const mm = String(Math.floor(ra / 60)).padStart(2, "0");
  const ss = String(ra % 60).padStart(2, "0");
  return { ...copy, body: copy.body.replace("{mm:ss}", `${mm}:${ss}`) };
}

createBtn.addEventListener("click", createRoomAndEnter);

joinForm.addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const code = reformatInput();
  if (!isValidCode(code)) {
    setFieldError(COPY.C17.body);
    joinCode.focus();
    return;
  }
  joinBtn.disabled = true;
  try {
    const res = await fetch("/api/rooms/join", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok) {
      location.href = `/r/${encodeURIComponent(data.code || code)}`;
      return;
    }
    if (res.status === 404) {
      // C18
      openModal(COPY.C18, { onPrimary: () => joinCode.focus() });
    } else if (res.status === 410) {
      // C20 (closed/expired; the API does not distinguish the reason here)
      openModal(COPY.C20, { onPrimary: createRoomAndEnter });
    } else if (res.status === 429) {
      openModal(withRetry(COPY.C22, res), {});
    } else if (res.status === 400) {
      setFieldError(COPY.C17.body);
    } else {
      setFieldError("加入失败，请稍后再试");
    }
  } catch {
    setFieldError("网络异常，请稍后再试");
  } finally {
    joinBtn.disabled = !isValidCode(normalizeCode(joinCode.value));
  }
});

reformatInput();
