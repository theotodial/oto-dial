import OtoVoiceContact from "../../../models/otovoice/OtoVoiceContact.js";

const COUNTRY_TZ = {
  '+90': 'Europe/Istanbul',
  '+92': 'Asia/Karachi',
  '+91': 'Asia/Kolkata',
  '+44': 'Europe/London',
  '+61': 'Australia/Sydney',
  '+971': 'Asia/Dubai',
  '+49': 'Europe/Berlin',
  '+33': 'Europe/Paris',
  '+34': 'Europe/Madrid',
  '+81': 'Asia/Tokyo',
  '+52': 'America/Mexico_City',
};

const NANP_TZ = {
  'America/New_York': ['212','646','917','305','786','404','617','202','215','416','514','704','813','407','313','216','412','919'],
  'America/Chicago': ['312','773','214','469','713','832','512','612','314','816','615','504','414','210','405'],
  'America/Denver': ['303','720','801','602','480','505','406','307','208','719'],
  'America/Los_Angeles': ['213','310','415','650','408','619','858','206','503','702','916','949','818','604'],
  'America/Anchorage': ['907'],
  'Pacific/Honolulu': ['808'],
};

export function normalizePhone(phone) {
  if (phone == null) return '';
  let s = String(phone).trim();
  const hasPlus = s.startsWith('+');
  s = s.replace(/[\s\-\(\)]/g, '');
  if (hasPlus && !s.startsWith('+')) s = '+' + s;
  if (!hasPlus && /^\d{10}$/.test(s)) s = '+1' + s;
  return s;
}

export function detectTimezoneFromPhone(phone, contact = null) {
  if (contact?.timezone) return contact.timezone;
  const p = normalizePhone(phone);
  for (const [code, tz] of Object.entries(COUNTRY_TZ)) {
    if (p.startsWith(code)) return tz;
  }
  if (p.startsWith('+1')) {
    const ac = p.slice(2, 5);
    for (const [tz, codes] of Object.entries(NANP_TZ)) {
      if (codes.includes(ac)) return tz;
    }
  }
  return 'America/New_York';
}

export function formatCallerMemory(contact) {
  if (!contact) return '';
  const lines = [];
  if (contact.lastOutcome) lines.push(`Last outcome: ${contact.lastOutcome}`);
  if (contact.summary) lines.push(`Summary: ${contact.summary}`);
  if (contact.keyFacts && Array.isArray(contact.keyFacts) && contact.keyFacts.length) {
    lines.push(`Key facts: ${String(contact.keyFacts.join('; '))}`);
  }
  if (contact.objections && Array.isArray(contact.objections) && contact.objections.length) {
    lines.push(`Objections: ${String(contact.objections.join('; '))}`);
  }
  if (contact.nextBestAction) lines.push(`Next best action: ${contact.nextBestAction}`);
  if (lines.length === 0) return '';
  return lines.join('\n');
}

export async function getCallerMemory({ userId, workspaceId = "", phone = "", ContactModel = OtoVoiceContact } = {}) {
  const normalized = normalizePhone(phone);
  let contact = null;
  if (ContactModel && typeof ContactModel.findOne === 'function') {
    contact = await ContactModel.findOne({ userId, workspaceId, phone: normalized });
  }
  const callerMemoryText = formatCallerMemory(contact);
  const lastCallSummary = contact?.summary ?? '';
  const timezone = contact?.timezone ?? detectTimezoneFromPhone(normalized, contact);
  return { contact, callerMemoryText, lastCallSummary, timezone };
}

export async function updateCallerMemoryAfterCall({ userId, workspaceId = "", phone = "", transcript = [], analysis = {}, ContactModel = OtoVoiceContact, fetchImpl = fetch } = {}) {
  if (!phone) return null;
  const normalized = normalizePhone(phone);
  let existing = null;
  if (ContactModel && typeof ContactModel.findOne === 'function') {
    existing = await ContactModel.findOne({ userId, workspaceId, phone: normalized });
  }
  const existingMemory = formatCallerMemory(existing);
  const transcriptText = Array.isArray(transcript)
    ? transcript.map((t) => `${t.role || 'speaker'}: ${t.text || t.content || ''}`).join('\n')
    : String(transcript ?? '');

  let update = {
    lastOutcome: analysis.outcome || 'unknown',
    summary: analysis.summary || transcriptText.slice(0, 500),
    keyFacts: Array.isArray(analysis.keyFacts) ? analysis.keyFacts : [],
    objections: Array.isArray(analysis.objections) ? analysis.objections : [],
    nextBestAction: analysis.nextBestAction || '',
  };

  const apiKey = process.env.NVIDIA_NIM_API_KEY;
  if (apiKey) {
    try {
      const model = process.env.OTOVOICE_NVIDIA_MODEL || 'nvidia/nemotron-3.5-super-vl-120b-a12b';
      const body = {
        model,
        messages: [
          { role: 'system', content: 'You are a call memory updater. Return ONLY valid JSON with keys: lastOutcome, summary, keyFacts (array), objections (array), nextBestAction.' },
          { role: 'user', content: `Existing memory:\n${existingMemory}\n\nNew transcript:\n${transcriptText}\n\nAnalysis:\n${JSON.stringify(analysis ?? {})}` },
        ],
        temperature: 0.2,
        stream: false,
      };
      const res = await fetchImpl('https://integrate.api.nvidia.com/v1/chat/completions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const content = data.choices?.[0]?.message?.content || '{}';
      let parsed = {};
      try { parsed = JSON.parse(content); } catch { parsed = JSON.parse(content.replace(/```json|```/g, '').trim()) || {}; }
      update = {
        lastOutcome: parsed.lastOutcome || update.lastOutcome,
        summary: parsed.summary || update.summary,
        keyFacts: Array.isArray(parsed.keyFacts) ? parsed.keyFacts : update.keyFacts,
        objections: Array.isArray(parsed.objections) ? parsed.objections : update.objections,
        nextBestAction: parsed.nextBestAction || update.nextBestAction,
      };
    } catch {
      // fall through to deterministic update
    }
  }

  const updateDoc = {
    $set: {
      ...update,
      lastCallAt: new Date(),
      updatedAt: new Date(),
    },
    $inc: { callCount: 1 },
    $setOnInsert: { createdAt: new Date(), phone: normalized, userId, workspaceId },
  };

  let updated = null;
  if (ContactModel && typeof ContactModel.findOneAndUpdate === 'function') {
    updated = await ContactModel.findOneAndUpdate(
      { userId, workspaceId, phone: normalized },
      updateDoc,
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );
  }
  return updated;
}
