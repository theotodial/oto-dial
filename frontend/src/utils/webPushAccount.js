/**
 * Web Push <-> account binding (pt62u tenant isolation).
 * A browser has ONE push endpoint. It must only ever be bound to the account
 * currently signed in, otherwise another account's SMS/call notifications show
 * up in this browser after an account switch.
 */
import API from "../api";

async function currentBrowserSubscription() {
  if (typeof window === "undefined" || !("serviceWorker" in navigator) || !("PushManager" in window)) return null;
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    if (!reg?.pushManager) return null;
    return await reg.pushManager.getSubscription();
  } catch {
    return null;
  }
}

/** On logout: unbind on the server (with the outgoing token) and kill the browser endpoint. */
export async function detachWebPushOnLogout(outgoingToken) {
  const sub = await currentBrowserSubscription();
  if (!sub) return;
  const endpoint = sub.endpoint;
  try {
    if (outgoingToken && endpoint) {
      await API.post(
        "/api/push/unsubscribe",
        { endpoint },
        { headers: { Authorization: `Bearer ${outgoingToken}` }, timeout: 4000 }
      );
    }
  } catch {
    /* best effort */
  }
  try {
    await sub.unsubscribe();
  } catch {
    /* best effort */
  }
}

/** On sign-in / account change: if this browser already has an endpoint, re-point it to this account. */
export async function rebindWebPushToCurrentUser() {
  if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
  const sub = await currentBrowserSubscription();
  if (!sub) return;
  try {
    const json = sub.toJSON ? sub.toJSON() : null;
    const auth = json?.keys?.auth;
    const p256dh = json?.keys?.p256dh;
    if (!json?.endpoint || !auth || !p256dh) return;
    await API.post("/api/push/subscribe", { endpoint: json.endpoint, keys: { auth, p256dh } });
  } catch {
    /* best effort */
  }
}
