import { SUBMIT_API_URL } from "./submit-config.js";

const badge = document.querySelector("#learnerCount");
const label = badge.querySelector("span");
const storageKey = "tn-learner-presence";
let identity;

function browserId() {
  const day = Math.floor(Date.now() / 86_400_000);
  if (identity?.day === day) return identity.id;
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey));
    if (saved?.day === day && typeof saved.id === "string") {
      identity = saved;
      return saved.id;
    }
  } catch {}
  identity = {day,id:crypto.randomUUID()};
  try { localStorage.setItem(storageKey,JSON.stringify(identity)); } catch {}
  return identity.id;
}

if (SUBMIT_API_URL) {
  const endpoint = new URL("/presence",SUBMIT_API_URL);
  const studying = () => document.body.dataset.view === "test";
  let lastMode = studying(), pending = false, refreshAgain = false;
  async function refresh() {
    if (document.hidden) return;
    if (pending) { refreshAgain = true; return; }
    pending = true;
    try {
      const body = studying() ? {id:browserId()} : {};
      const response = await fetch(endpoint,{
        method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body),
        credentials:"omit",redirect:"error",signal:AbortSignal.timeout(7000)
      });
      if (!response.ok) throw new Error("Presence unavailable");
      const {count} = await response.json();
      if (!Number.isSafeInteger(count) || count < 0) throw new Error("Invalid learner count");
      label.textContent = count.toLocaleString("vi-VN") + " người đang học";
      badge.hidden = false;
    } catch {
      badge.hidden = true;
    } finally {
      pending = false;
      if (refreshAgain) { refreshAgain = false; refresh(); }
    }
  }
  new MutationObserver(() => {
    const mode = studying();
    if (mode !== lastMode) { lastMode = mode; refresh(); }
  }).observe(document.body,{attributes:true,attributeFilter:["data-view"]});
  document.addEventListener("visibilitychange",refresh);
  setInterval(refresh,30_000);
  refresh();
}
