/**
 * What still points at an OTO Voice agent, and a safe tenant-scoped delete.
 * Pure over injected models (unit-tested with in-memory fakes); every query is scoped to the caller's userId.
 */
export const BLOCKING_CAMPAIGN_STATUSES = ["running", "paused"];

const sid = (v) => (v == null ? "" : String(v));

export async function findAgentReferences({ userId, agentId, models }) {
  const { Number: NumberModel, Campaign, Agent, Integration } = models;
  const [numbers, campaigns, handoffAgents, integration] = await Promise.all([
    NumberModel.find({ userId, agentId, status: { $ne: "released" } }).select("phoneNumber status").lean(),
    Campaign.find({ userId, agentId }).select("name status").lean(),
    Agent.find({ userId, "handoffTargets.agentId": sid(agentId) }).select("name").lean(),
    Integration ? Integration.findOne({ userId }).select("numberRoutes").lean() : null,
  ]);
  const routes = (integration?.numberRoutes || []).filter((r) => sid(r.agentId) === sid(agentId));
  const handoffs = handoffAgents.filter((a) => sid(a._id) !== sid(agentId));
  return {
    numbers: numbers.map((n) => ({ id: sid(n._id), phoneNumber: n.phoneNumber, status: n.status })),
    routes: routes.map((r) => ({ phoneNumber: r.phoneNumber })),
    campaigns: campaigns.map((c) => ({ id: sid(c._id), name: c.name, status: c.status, blocking: BLOCKING_CAMPAIGN_STATUSES.includes(c.status) })),
    handoffAgents: handoffs.map((a) => ({ id: sid(a._id), name: a.name })),
  };
}

/**
 * Delete an agent the caller owns. Blocks (409) while a running or paused campaign uses it; otherwise unassigns
 * it from the caller's numbers / number routes and removes it from other agents' handoff lists, then deletes it.
 * Its widget, SIP address and A/B test live on the agent document and go with it.
 */
export async function deleteAgentSafely({ userId, agentId, models, isValidId = () => true }) {
  if (!agentId || !isValidId(agentId)) return { status: 404, body: { error: "Agent not found" } };
  const agent = await models.Agent.findOne({ _id: agentId, userId }).select("_id name").lean();
  if (!agent) return { status: 404, body: { error: "Agent not found" } };
  const refs = await findAgentReferences({ userId, agentId, models });
  const blocking = refs.campaigns.filter((c) => c.blocking);
  if (blocking.length) {
    const names = blocking.map((c) => `"${c.name}" (${c.status})`).join(", ");
    return {
      status: 409,
      body: { error: `${agent.name} is used by campaign ${names}. Stop the campaign or switch it to another agent, then delete.`, code: "agent_in_use", references: refs },
    };
  }
  const { Number: NumberModel, Agent, Integration } = models;
  let numbers = 0, routes = 0, handoffs = 0;
  if (refs.numbers.length) {
    const r = await NumberModel.updateMany({ userId, agentId }, { $set: { agentId: null } });
    numbers = r?.modifiedCount ?? refs.numbers.length;
  }
  if (refs.routes.length && Integration) {
    await Integration.updateOne({ userId }, { $set: { "numberRoutes.$[r].agentId": null } }, { arrayFilters: [{ "r.agentId": agentId }] });
    routes = refs.routes.length;
  }
  if (refs.handoffAgents.length) {
    const r = await Agent.updateMany({ userId, "handoffTargets.agentId": sid(agentId) }, { $pull: { handoffTargets: { agentId: sid(agentId) } } });
    handoffs = r?.modifiedCount ?? refs.handoffAgents.length;
  }
  await Agent.deleteOne({ _id: agentId, userId });
  return { status: 200, body: { ok: true, name: agent.name, unassigned: { numbers, routes, handoffs }, campaigns: refs.campaigns.length } };
}
