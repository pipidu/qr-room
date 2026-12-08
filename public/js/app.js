const createBtn = document.getElementById("btn-create");
const createResult = document.getElementById("create-result");
const joinBtn = document.getElementById("btn-join");
const joinCode = document.getElementById("join-code");
const joinResult = document.getElementById("join-result");

createBtn?.addEventListener("click", async () => {
  createResult.hidden = false;
  createResult.textContent = "创建中…";
  try {
    const res = await fetch("/api/rooms", { method: "POST" });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || res.statusText);
    createResult.textContent = `码 ${data.code}\n${data.url}\n过期 ${new Date(data.expiresAt).toLocaleString()}`;
    location.href = `/r/${data.code}`;
  } catch (e) {
    createResult.textContent = String(e);
  }
});

joinBtn?.addEventListener("click", async () => {
  const code = (joinCode?.value || "").trim();
  joinResult.hidden = false;
  joinResult.textContent = "校验中…";
  try {
    const res = await fetch("/api/rooms/join", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || res.statusText);
    location.href = `/r/${data.code || code.toUpperCase()}`;
  } catch (e) {
    joinResult.textContent = String(e);
  }
});
