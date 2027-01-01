import sharedApi from "../api";

/**
 * The app-wide client never throws: failures resolve as { data, error, status }. OTO Voice screens use
 * try/catch, so without this a failed save/delete looked like success (e.g. "Agent deleted" on a 404/502).
 * Reject on failures with an axios-like error (err.response.status / err.response.data.error).
 */
function rejectOnFailure(res) {
  const failed = res && typeof res === "object" && !res.config && !res.headers && "error" in res && Number(res.status) >= 400;
  if (!failed) return res;
  const err = new Error(typeof res.error === "string" ? res.error : "Request failed");
  err.response = res.response || { status: res.status, data: res.data };
  if (!err.response.data) err.response.data = res.data || { error: err.message };
  throw err;
}

export const otovoiceHttp = {
  get: (url, config) => sharedApi.get(url, config).then(rejectOnFailure),
  post: (url, body, config) => sharedApi.post(url, body, config).then(rejectOnFailure),
  put: (url, body, config) => sharedApi.put(url, body, config).then(rejectOnFailure),
  patch: (url, body, config) => sharedApi.patch(url, body, config).then(rejectOnFailure),
  delete: (url, config) => sharedApi.delete(url, config).then(rejectOnFailure),
};
const axiosInstance = otovoiceHttp;

const BASE = "/api/otovoice";

export function asArray(v, key) {
  if (Array.isArray(v)) return v;
  if (v && typeof v === 'object') {
    if (key && Array.isArray(v[key])) return v[key];
    for (const k of ['data','items','results', key].filter(Boolean)) if (Array.isArray(v[k])) return v[k];
  }
  return [];
}

export function asObject(v) {
  return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
}

export async function getOverview() {
  const { data } = await axiosInstance.get(`${BASE}/overview`);
  return asObject(data);
}

export async function getVoices() {
  const { data } = await axiosInstance.get(`${BASE}/voices`);
  return asArray(data);
}

export async function getEngineStatus() {
  try {
    const { data } = await axiosInstance.get(`${BASE}/engine/status`);
    return data && typeof data === 'object' ? data : { enabled: false, healthy: false };
  } catch {
    return { enabled: false, healthy: false };
  }
}

export async function listAgents() {
  const { data } = await axiosInstance.get(`${BASE}/agents`);
  return asArray(data, 'agents');
}

export async function createAgent(data) {
  const { data: res } = await axiosInstance.post(`${BASE}/agents`, data);
  return res;
}

export async function updateAgent(id, data) {
  const { data: res } = await axiosInstance.put(`${BASE}/agents/${id}`, data);
  return res;
}

export async function deleteAgent(id) {
  const { data } = await axiosInstance.delete(`${BASE}/agents/${id}`);
  return data;
}

/** What still points at an agent (numbers, campaigns, other agents' handoffs) before deleting it. */
export async function getAgentReferences(id) {
  const { data } = await axiosInstance.get(`${BASE}/agents/${id}/references`);
  return data;
}

export async function runTextTest(data) {
  const { data: res } = await axiosInstance.post(`${BASE}/test/chat`, data);
  return res;
}

export async function getIntegrations() {
  const { data } = await axiosInstance.get(`${BASE}/integrations`);
  return asObject(data);
}

export async function updateIntegrations(data) {
  const { data: res } = await axiosInstance.put(`${BASE}/integrations`, data);
  return res;
}

export async function listCalls() {
  const { data } = await axiosInstance.get(`${BASE}/calls`);
  return asArray(data, 'calls');
}

export async function analyzeCall(id) {
  const { data: res } = await axiosInstance.post(`${BASE}/calls/${id}/analyze`);
  return res;
}

export async function getWallet() {
  const { data } = await axiosInstance.get(`${BASE}/wallet`);
  return asObject(data);
}

export async function updateWalletMode(billingMode) {
  const { data: res } = await axiosInstance.put(`${BASE}/wallet/mode`, { billingMode });
  return res;
}

export async function getBillingSummary() {
  const { data } = await axiosInstance.get("/api/billing/summary");
  return asObject(data);
}

/** payload: { plan: "starter" | "pro" | "elite" } or { topup: "payg_15" | ... } or { priceId, mode }. */
export async function createBillingCheckout(payload) {
  const { data } = await axiosInstance.post("/api/billing/checkout-session", payload);
  return asObject(data);
}

export async function openBillingPortal() {
  const { data } = await axiosInstance.post("/api/billing/portal", {});
  return asObject(data);
}

export async function setTestMode(enabled) {
  const { data: res } = await axiosInstance.put(`${BASE}/wallet/test-mode`, { enabled });
  return asObject(res);
}

export async function getGoogleCalendarAuthUrl() {
  const { data } = await axiosInstance.get(`${BASE}/connectors/google-calendar/auth-url`);
  return asObject(data);
}

export async function callMyPhoneToTest(payload) {
  const { data } = await axiosInstance.post(`${BASE}/test/call-phone`, payload);
  return asObject(data);
}

export async function getPhoneCallStatus() {
  const { data } = await axiosInstance.get(`${BASE}/phone/status`);
  return asObject(data);
}

export async function getCall(id) {
  const { data } = await axiosInstance.get(`${BASE}/calls/${encodeURIComponent(id)}`);
  return asObject(asObject(data).call);
}

export async function hangupCall(id) {
  const { data } = await axiosInstance.post(`${BASE}/calls/${encodeURIComponent(id)}/hangup`);
  return asObject(data);
}

export async function publishAgent(id, note = '') {
  const { data } = await axiosInstance.post(`${BASE}/agents/${encodeURIComponent(id)}/publish`, { note });
  return asObject(data);
}

export async function listAgentVersions(id) {
  const { data } = await axiosInstance.get(`${BASE}/agents/${encodeURIComponent(id)}/versions`);
  const obj = asObject(data);
  return { ...obj, versions: asArray(obj.versions) };
}

export async function restoreAgentVersion(id, version) {
  const { data } = await axiosInstance.post(`${BASE}/agents/${encodeURIComponent(id)}/versions/${version}/restore`);
  return asObject(data);
}

export async function getAnalytics(days = 30) {
  const { data } = await axiosInstance.get(`${BASE}/analytics`, { params: { days } });
  return asObject(data);
}

export async function getProviderStatus() {
  const { data } = await axiosInstance.get(`${BASE}/status`);
  const obj = asObject(data);
  return { ...obj, providers: asArray(obj.providers) };
}

export async function migrateAgentsToDeepgram() {
  const { data } = await axiosInstance.post(`${BASE}/agents/migrate-deepgram`);
  return asObject(data);
}

export async function duplicateAgent(id) {
  const { data } = await axiosInstance.post(`${BASE}/agents/${id}/duplicate`);
  return asObject(data);
}

export async function previewVoice(payload) {
  const { data } = await axiosInstance.post(`${BASE}/voices/preview`, payload);
  return asObject(data);
}

export async function getPhoneNumbers() {
  const { data } = await axiosInstance.get(`${BASE}/numbers`);
  const obj = asObject(data);
  return { ...obj, numbers: asArray(obj.numbers) };
}

export async function assignPhoneNumber(payload) {
  const { data } = await axiosInstance.put(`${BASE}/numbers/assign`, payload);
  return asObject(data);
}

export async function listKnowledgeBases() {
  const { data } = await axiosInstance.get(`${BASE}/knowledge-bases`);
  return asArray(data);
}

export async function createKnowledgeBase(payload) {
  const { data: res } = await axiosInstance.post(`${BASE}/knowledge-bases`, payload);
  return res;
}

export async function getKnowledgeBase(id) {
  const { data: res } = await axiosInstance.get(`${BASE}/knowledge-bases/${id}`);
  return res;
}

export async function deleteKnowledgeBase(id) {
  await axiosInstance.delete(`${BASE}/knowledge-bases/${id}`);
}

export async function uploadKnowledgeFile(id, file, title) {
  const formData = new FormData();
  formData.append("file", file);
  if (title) formData.append("title", title);
  const { data: res } = await axiosInstance.post(`${BASE}/knowledge-bases/${id}/upload`, formData);
  return res;
}

export async function addKnowledgeText(id, payload) {
  const { data: res } = await axiosInstance.post(`${BASE}/knowledge-bases/${id}/text`, payload);
  return res;
}

export async function addKnowledgeUrl(id, payload) {
  const { data: res } = await axiosInstance.post(`${BASE}/knowledge-bases/${id}/url`, payload);
  return res;
}

export async function syncKnowledgeBase(id, sourceId) {
  const { data: res } = await axiosInstance.post(`${BASE}/knowledge-bases/${id}/sync`, { sourceId });
  return res;
}

export async function searchKnowledgeBase(id, query, topK = 3) {
  const { data: res } = await axiosInstance.post(`${BASE}/knowledge-bases/${id}/search`, { query, topK });
  return res;
}

export async function listContacts() {
  const { data } = await axiosInstance.get(`${BASE}/contacts`);
  return asArray(data);
}

export async function upsertContact(phone, payload) {
  const { data: res } = await axiosInstance.put(`${BASE}/contacts/${phone}`, payload);
  return res;
}

export async function deleteContact(id) {
  await axiosInstance.delete(`${BASE}/contacts/${id}`);
}

export async function runScenarioSuite(payload) {
  const { data: res } = await axiosInstance.post(`${BASE}/test/scenarios/run`, payload);
  return res;
}

// Phase 4: Pro Templates, Signed CRM Webhooks, Workspace API Keys, Campaigns
export async function listProTemplates() {
  const { data } = await axiosInstance.get(`${BASE}/templates`);
  return asArray(data, 'templates');
}

export async function cloneProTemplate(id, payload = {}) {
  const { data } = await axiosInstance.post(`${BASE}/templates/${id}/clone`, payload);
  return asObject(data);
}

export async function getWebhookConfig() {
  const { data } = await axiosInstance.get(`${BASE}/webhooks/config`);
  return asObject(data);
}

export async function updateWebhookConfig(payload) {
  const { data } = await axiosInstance.put(`${BASE}/webhooks/config`, payload);
  return asObject(data);
}

export async function listWebhookDeliveries() {
  const { data } = await axiosInstance.get(`${BASE}/webhooks/deliveries`);
  return asArray(data, 'deliveries');
}

export async function sendTestWebhook(payload = {}) {
  const { data } = await axiosInstance.post(`${BASE}/webhooks/test`, payload);
  return asObject(data);
}

export async function listApiKeys() {
  const { data } = await axiosInstance.get(`${BASE}/api-keys`);
  return asArray(data, 'keys');
}

export async function createApiKey(payload = {}) {
  const { data } = await axiosInstance.post(`${BASE}/api-keys`, payload);
  return asObject(data);
}

export async function rotateApiKey(id) {
  const { data } = await axiosInstance.post(`${BASE}/api-keys/${id}/rotate`);
  return asObject(data);
}

export async function revokeApiKey(id) {
  const { data } = await axiosInstance.delete(`${BASE}/api-keys/${id}`);
  return asObject(data);
}

export async function listCampaigns() {
  const { data } = await axiosInstance.get(`${BASE}/campaigns`);
  return asArray(data, 'campaigns');
}

export async function createCampaign(payload) {
  const { data } = await axiosInstance.post(`${BASE}/campaigns`, payload);
  return asObject(data);
}

export async function getCampaign(id, status = '') {
  const qs = status ? `?status=${encodeURIComponent(status)}` : '';
  const { data } = await axiosInstance.get(`${BASE}/campaigns/${id}${qs}`);
  return asObject(data);
}

export async function deleteCampaign(id) {
  const { data } = await axiosInstance.delete(`${BASE}/campaigns/${id}`);
  return asObject(data);
}

export async function importCampaignLeads(id, { file, rawCsv, mapping } = {}) {
  if (file) {
    const fd = new FormData();
    fd.append('file', file);
    if (mapping) fd.append('mapping', JSON.stringify(mapping));
    const { data } = await axiosInstance.post(`${BASE}/campaigns/${id}/import`, fd, {
      headers: { 'Content-Type': 'multipart/form-data' },
    });
    return asObject(data);
  }
  const { data } = await axiosInstance.post(`${BASE}/campaigns/${id}/import`, { rawCsv, mapping });
  return asObject(data);
}

export async function startCampaign(id) {
  const { data } = await axiosInstance.post(`${BASE}/campaigns/${id}/start`);
  return asObject(data);
}

export async function pauseCampaign(id) {
  const { data } = await axiosInstance.post(`${BASE}/campaigns/${id}/pause`);
  return asObject(data);
}

export async function resumeCampaign(id) {
  const { data } = await axiosInstance.post(`${BASE}/campaigns/${id}/resume`);
  return asObject(data);
}

export async function stopCampaign(id) {
  const { data } = await axiosInstance.post(`${BASE}/campaigns/${id}/stop`);
  return asObject(data);
}

export async function markPhoneDnc(phone, reason = 'Marked DNC from Campaigns UI') {
  const { data } = await axiosInstance.post(`${BASE}/contacts/${encodeURIComponent(phone)}/dnc`, { reason });
  return asObject(data);
}

export function getCampaignExportUrl(id) {
  return `${BASE}/campaigns/${id}/export`;
}

// Self-learning suggestions (pending knowledge gaps from real calls)
export async function listKbSuggestions(agentId) {
  const { data } = await axiosInstance.get(`${BASE}/agents/${agentId}/kb-suggestions`);
  return asObject(data);
}

export async function approveKbSuggestion(id, payload = {}) {
  const { data } = await axiosInstance.post(`${BASE}/kb-suggestions/${id}/approve`, payload);
  return asObject(data);
}

export async function dismissKbSuggestion(id) {
  const { data } = await axiosInstance.post(`${BASE}/kb-suggestions/${id}/dismiss`);
  return asObject(data);
}

// --- Voicemail drop
export async function uploadVoicemailAudio(agentId, file) {
  const audioBase64 = await new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result || ''));
    r.onerror = () => reject(new Error('Could not read the file'));
    r.readAsDataURL(file);
  });
  const { data } = await axiosInstance.post(`${BASE}/agents/${agentId}/voicemail-audio`, { audioBase64 });
  return asObject(data);
}

export async function previewVoicemail(agentId, message) {
  const { data } = await axiosInstance.post(`${BASE}/agents/${agentId}/voicemail-preview`, { message });
  return asObject(data);
}

// --- Custom function tools
export async function getCustomTools(agentId) {
  const { data } = await axiosInstance.get(`${BASE}/agents/${agentId}/custom-tools`);
  return asArray(data, 'tools');
}

export async function saveCustomTools(agentId, tools) {
  const { data } = await axiosInstance.put(`${BASE}/agents/${agentId}/custom-tools`, { tools });
  return asArray(data, 'tools');
}

export async function testCustomTool(agentId, toolId, args) {
  const { data } = await axiosInstance.post(`${BASE}/agents/${agentId}/custom-tools/${toolId}/test`, { args });
  return asObject(data);
}

// --- OTO Voice numbers (search / buy / release)
export async function getOwnedOtoVoiceNumbers() {
  const { data } = await axiosInstance.get(`${BASE}/numbers/owned`);
  return asObject(data);
}

export async function searchOtoVoiceNumbers(params) {
  const { data } = await axiosInstance.get(`${BASE}/numbers/available`, { params });
  return asObject(data);
}

export async function purchaseOtoVoiceNumber(payload) {
  const { data } = await axiosInstance.post(`${BASE}/numbers/purchase`, payload);
  return asObject(data);
}

export async function retryOtoVoiceNumber(id, phoneNumber) {
  const { data } = await axiosInstance.post(`${BASE}/numbers/${id}/retry`, { phoneNumber });
  return asObject(data);
}

export async function releaseOtoVoiceNumber(id) {
  const { data } = await axiosInstance.delete(`${BASE}/numbers/${id}`);
  return asObject(data);
}

export async function setOtoVoiceCallerName(id, callerName) {
  const { data } = await axiosInstance.put(`${BASE}/numbers/${id}/caller-name`, { callerName });
  return asObject(data);
}

// --- A/B tests of published versions
export async function getAbTest(agentId) {
  const { data } = await axiosInstance.get(`${BASE}/agents/${agentId}/ab-test`);
  return asObject(data);
}

export async function saveAbTest(agentId, payload) {
  const { data } = await axiosInstance.put(`${BASE}/agents/${agentId}/ab-test`, payload);
  return asObject(data);
}

export async function getAbResults(days = 30) {
  const { data } = await axiosInstance.get(`${BASE}/analytics/ab`, { params: { days } });
  return asObject(data);
}

// --- Website call widget
export async function getWidget(agentId) {
  const { data } = await axiosInstance.get(`${BASE}/agents/${agentId}/widget`);
  return asObject(data);
}

export async function saveWidget(agentId, payload) {
  const { data } = await axiosInstance.put(`${BASE}/agents/${agentId}/widget`, payload);
  return asObject(data);
}

export async function rotateWidgetKey(agentId) {
  const { data } = await axiosInstance.post(`${BASE}/agents/${agentId}/widget/rotate`);
  return asObject(data);
}

// --- HubSpot CRM
export async function getHubspot() {
  const { data } = await axiosInstance.get(`${BASE}/integrations/hubspot`);
  return asObject(data);
}

export async function saveHubspot(payload) {
  const { data } = await axiosInstance.put(`${BASE}/integrations/hubspot`, payload);
  return asObject(data);
}

export async function disconnectHubspot() {
  const { data } = await axiosInstance.delete(`${BASE}/integrations/hubspot`);
  return asObject(data);
}

export async function testHubspot() {
  const { data } = await axiosInstance.post(`${BASE}/integrations/hubspot/test`);
  return asObject(data);
}

export async function pushCallToCrm(callId) {
  const { data } = await axiosInstance.post(`${BASE}/calls/${callId}/crm-push`);
  return asObject(data);
}

// --- BYO SIP inbound address
export async function getSip(agentId) {
  const { data } = await axiosInstance.get(`${BASE}/agents/${agentId}/sip`);
  return asObject(data);
}

export async function saveSip(agentId, payload) {
  const { data } = await axiosInstance.put(`${BASE}/agents/${agentId}/sip`, payload);
  return asObject(data);
}

export async function rotateSip(agentId) {
  const { data } = await axiosInstance.post(`${BASE}/agents/${agentId}/sip/rotate`);
  return asObject(data);
}

// --- QA trends
export async function getConcurrency() {
  const { data } = await axiosInstance.get(`${BASE}/concurrency`);
  return asObject(data);
}

export async function addExtraLine() {
  const { data } = await axiosInstance.post("/api/billing/extra-line", {});
  return asObject(data);
}

export async function listFollowups(params = {}) {
  const { data } = await axiosInstance.get(`${BASE}/followups`, { params });
  return asObject(data);
}

export async function getFollowup(id) {
  const { data } = await axiosInstance.get(`${BASE}/followups/${encodeURIComponent(id)}`);
  return asObject(data);
}

export async function patchFollowup(id, payload) {
  const { data } = await axiosInstance.patch(`${BASE}/followups/${encodeURIComponent(id)}`, payload);
  return asObject(data);
}

export async function sendFollowupSms(id, payload = {}) {
  const { data } = await axiosInstance.post(`${BASE}/followups/${encodeURIComponent(id)}/sms`, payload);
  return asObject(data);
}

export async function sendFollowupEmail(id, payload = {}) {
  const { data } = await axiosInstance.post(`${BASE}/followups/${encodeURIComponent(id)}/email`, payload);
  return asObject(data);
}

export async function getRecentsEligibility() {
  const { data } = await axiosInstance.get(`${BASE}/recents/eligibility`);
  return asObject(data);
}

export async function listRecents(params = {}) {
  const { data } = await axiosInstance.get(`${BASE}/recents`, { params });
  return asObject(data);
}

export async function getQaTrends({ days = 30, real = false, agentId = "" } = {}) {
  const { data } = await axiosInstance.get(`${BASE}/analytics/qa`, { params: { days, ...(real ? { real: 1 } : {}), ...(agentId ? { agentId } : {}) } });
  return asObject(data);
}
