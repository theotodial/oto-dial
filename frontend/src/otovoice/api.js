import axiosInstance from "../api";

const BASE = "/otovoice";

export async function getOverview() {
  const { data } = await axiosInstance.get(`${BASE}/overview`);
  return data ?? {};
}

export async function getVoices() {
  const { data } = await axiosInstance.get(`${BASE}/voices`);
  return data ?? [];
}

export async function listAgents() {
  const { data } = await axiosInstance.get(`${BASE}/agents`);
  return data ?? [];
}

export async function createAgent(data) {
  const { data: res } = await axiosInstance.post(`${BASE}/agents`, data);
  return res;
}

export async function updateAgent(id, data) {
  const { data: res } = await axiosInstance.patch(`${BASE}/agents/${id}`, data);
  return res;
}

export async function deleteAgent(id) {
  await axiosInstance.delete(`${BASE}/agents/${id}`);
}

export async function runTextTest(data) {
  const { data: res } = await axiosInstance.post(`${BASE}/test-lab/run`, data);
  return res;
}

export async function getIntegrations() {
  const { data } = await axiosInstance.get(`${BASE}/integrations`);
  return data ?? {};
}

export async function updateIntegrations(data) {
  const { data: res } = await axiosInstance.patch(`${BASE}/integrations`, data);
  return res;
}

export async function listCalls() {
  const { data } = await axiosInstance.get(`${BASE}/calls`);
  return data ?? [];
}

export async function analyzeCall(id) {
  const { data: res } = await axiosInstance.post(`${BASE}/calls/${id}/analyze`);
  return res;
}

export async function getWallet() {
  const { data } = await axiosInstance.get(`${BASE}/wallet`);
  return data ?? {};
}

export async function updateWalletMode(billingMode) {
  const { data: res } = await axiosInstance.patch(`${BASE}/wallet/mode`, { billingMode });
  return res;
}

export async function getGoogleCalendarAuthUrl() {
  const { data } = await axiosInstance.get(`${BASE}/connectors/google-calendar/auth-url`);
  return data ?? {};
}

export async function callMyPhoneToTest(payload) {
  const { data } = await axiosInstance.post(`${BASE}/test/call-phone`, payload);
  return data ?? {};
}

export async function getProviderStatus() {
  const { data } = await axiosInstance.get(`${BASE}/status`);
  return data ?? {};
}
