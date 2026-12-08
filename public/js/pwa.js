// C9 PWA: register the service worker in secure contexts only (HTTPS / localhost).
// Any failure is swallowed so the app keeps working exactly as before.
(() => {
  if (!("serviceWorker" in navigator) || !window.isSecureContext) return;
  const register = () => {
    navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" }).catch(() => {});
  };
  if (document.readyState === "complete") register();
  else window.addEventListener("load", register, { once: true });
})();
