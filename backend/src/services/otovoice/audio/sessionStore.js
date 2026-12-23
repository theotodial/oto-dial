const liveSessions = new Map();

export function rememberLiveSession(session, userId) {
  if (!session?.sessionId) return;
  liveSessions.set(session.sessionId, {
    userId: String(userId || ""),
    session,
    savedAt: Date.now(),
  });
}

export function getLiveSession(sessionId, userId) {
  const row = liveSessions.get(String(sessionId || ""));
  if (!row) return null;
  if (userId && row.userId && row.userId !== String(userId)) return null;
  return row.session;
}

export function forgetLiveSession(sessionId) {
  liveSessions.delete(String(sessionId || ""));
}

export function rollingHistory(history = [], maxTurns = 16) {
  const rows = Array.isArray(history) ? history.filter((h) => h && (h.role === "user" || h.role === "assistant") && h.content) : [];
  const maxMessages = Math.max(2, Number(maxTurns) || 16) * 2;
  return rows.slice(-maxMessages).map((h) => ({ role: h.role, content: h.content }));
}

export function historyTurnCount(history = []) {
  return (Array.isArray(history) ? history : []).filter((h) => h?.role === "user").length;
}

export function isMidCallHello(text, history = []) {
  const spoken = String(text || "").trim().toLowerCase().replace(/[.!?]+$/g, "");
  if (!/^(hello|hey|hi|are you there|you there|you still there)$/.test(spoken)) return false;
  return (Array.isArray(history) ? history : []).some((h) => h?.role === "user");
}
