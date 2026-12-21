import axiosInstance from "../api";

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
  await axiosInstance.delete(`${BASE}/agents/${id}`);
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

export async function getGoogleCalendarAuthUrl() {
  const { data } = await axiosInstance.get(`${BASE}/connectors/google-calendar/auth-url`);
  return asObject(data);
}

export async function callMyPhoneToTest(payload) {
  const { data } = await axiosInstance.post(`${BASE}/test/call-phone`, payload);
  return asObject(data);
}

export async function getProviderStatus() {
  const { data } = await axiosInstance.get(`${BASE}/status`);
  const obj = asObject(data);
  return { ...obj, providers: asArray(obj.providers) };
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
