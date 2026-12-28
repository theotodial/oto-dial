import express from 'express';
import { otovoiceLimits } from '../services/otovoice/utils/rateLimits.js';
import multer from 'multer';
import {
  OtoVoiceAgent,
  OtoVoiceKnowledgeBase,
  OtoVoiceKnowledgeChunk,
  OtoVoiceContact,
} from '../models/otovoice/index.js';
import {
  extractPdfText,
  fetchUrlText,
  formatFaqsToText,
  indexSourceChunks,
  retrieveKnowledgeChunks,
} from '../services/otovoice/knowledge/index.js';
import {
  getCallerMemory,
  detectTimezoneFromPhone,
  normalizePhone,
} from '../services/otovoice/memory/contacts.js';
import { runScenarioSuite } from '../services/otovoice/qa/evaluator.js';

const router = express.Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

const asyncHandler = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// 1. GET /knowledge-bases
router.get('/knowledge-bases', asyncHandler(async (req, res) => {
  const kbs = await OtoVoiceKnowledgeBase.find({ userId: req.userId }).sort({ createdAt: -1 });
  return res.json(kbs);
}));

// 2. POST /knowledge-bases
router.post('/knowledge-bases', asyncHandler(async (req, res) => {
  const { name, description, workspaceId } = req.body;
  if (!name || !String(name).trim()) {
    return res.status(400).json({ error: 'name is required' });
  }
  const kb = await OtoVoiceKnowledgeBase.create({
    name: String(name).trim(),
    description,
    workspaceId,
    userId: req.userId,
  });
  return res.status(201).json(kb);
}));

// 3. GET /knowledge-bases/:id
router.get('/knowledge-bases/:id', asyncHandler(async (req, res) => {
  const kb = await OtoVoiceKnowledgeBase.findOne({ _id: req.params.id, userId: req.userId });
  if (!kb) return res.status(404).json({ error: 'Knowledge base not found' });
  const chunks = await OtoVoiceKnowledgeChunk.find({ kbId: kb._id, userId: req.userId }).limit(10);
  return res.json({ kb, chunks });
}));

// 4. DELETE /knowledge-bases/:id
router.delete('/knowledge-bases/:id', asyncHandler(async (req, res) => {
  const kb = await OtoVoiceKnowledgeBase.findOneAndDelete({ _id: req.params.id, userId: req.userId });
  if (!kb) return res.status(404).json({ error: 'Knowledge base not found' });
  await OtoVoiceKnowledgeChunk.deleteMany({ kbId: kb._id, userId: req.userId });
  await OtoVoiceAgent.updateMany({ userId: req.userId }, { $pull: { knowledgeBaseIds: kb._id } });
  return res.json({ ok: true });
}));

// 5. POST /knowledge-bases/:id/upload
router.post('/knowledge-bases/:id/upload', otovoiceLimits.ingest, upload.single('file'), asyncHandler(async (req, res) => {
  const kb = await OtoVoiceKnowledgeBase.findOne({ _id: req.params.id, userId: req.userId });
  if (!kb) return res.status(404).json({ error: 'Knowledge base not found' });
  if (!req.file) return res.status(400).json({ error: 'file is required' });
  const ext = (req.file.originalname.split('.').pop() || '').toLowerCase();
  if (!['pdf', 'txt', 'md'].includes(ext)) {
    return res.status(400).json({ error: 'Unsupported file type' });
  }
  let text = '';
  if (ext === 'pdf') {
    text = await extractPdfText(req.file.buffer);
  } else {
    text = req.file.buffer.toString('utf8');
  }
  const source = {
    type: ext,
    title: req.body?.title || req.file.originalname,
    filename: req.file.originalname,
    contentLength: text.length,
    lastSyncedAt: new Date(),
    status: 'ready',
  };
  kb.sources.push(source);
  await kb.save();
  const savedSource = kb.sources[kb.sources.length - 1];
  const idx = await indexSourceChunks({
    userId: req.userId,
    kbId: kb._id,
    sourceId: String(savedSource._id),
    sourceTitle: savedSource.title || '',
    sourceType: savedSource.type || 'txt',
    text,
  });
  savedSource.chunkCount = idx.chunkCount || 0;
  let chunkCount = 0;
  for (const s of kb.sources) chunkCount += s.chunkCount || 0;
  kb.chunkCount = chunkCount;
  await kb.save();
  return res.status(201).json({ kb, source: savedSource, chunkCount });
}));

// 6. POST /knowledge-bases/:id/text
router.post('/knowledge-bases/:id/text', asyncHandler(async (req, res) => {
  const kb = await OtoVoiceKnowledgeBase.findOne({ _id: req.params.id, userId: req.userId });
  if (!kb) return res.status(404).json({ error: 'Knowledge base not found' });
  const { title, type = 'txt', content = '', faqs = [] } = req.body;
  let text = content;
  if (type === 'faq') {
    text = formatFaqsToText(faqs);
  }
  if (!text || !String(text).trim()) {
    return res.status(400).json({ error: 'content is required' });
  }
  const source = {
    type,
    title: title || 'Text source',
    contentLength: text.length,
    lastSyncedAt: new Date(),
    status: 'ready',
  };
  kb.sources.push(source);
  await kb.save();
  const savedSource = kb.sources[kb.sources.length - 1];
  const idx = await indexSourceChunks({
    userId: req.userId,
    kbId: kb._id,
    sourceId: String(savedSource._id),
    sourceTitle: savedSource.title || '',
    sourceType: savedSource.type || 'txt',
    text,
  });
  savedSource.chunkCount = idx.chunkCount || 0;
  let chunkCount = 0;
  for (const s of kb.sources) chunkCount += s.chunkCount || 0;
  kb.chunkCount = chunkCount;
  await kb.save();
  return res.status(201).json({ kb, source: savedSource, chunkCount });
}));

// 7. POST /knowledge-bases/:id/url
router.post('/knowledge-bases/:id/url', otovoiceLimits.ingest, asyncHandler(async (req, res) => {
  const kb = await OtoVoiceKnowledgeBase.findOne({ _id: req.params.id, userId: req.userId });
  if (!kb) return res.status(404).json({ error: 'Knowledge base not found' });
  const { url, title } = req.body;
  if (!url) return res.status(400).json({ error: 'url is required' });
  let text;
  try {
    text = await fetchUrlText(url);
  } catch (err) {
    return res.status(400).json({ error: err.message || 'Failed to fetch URL' });
  }
  const source = {
    type: 'url',
    title: title || url,
    url,
    contentLength: text.length,
    lastSyncedAt: new Date(),
    status: 'ready',
  };
  kb.sources.push(source);
  await kb.save();
  const savedSource = kb.sources[kb.sources.length - 1];
  const idx = await indexSourceChunks({
    userId: req.userId,
    kbId: kb._id,
    sourceId: String(savedSource._id),
    sourceTitle: savedSource.title || '',
    sourceType: savedSource.type || 'txt',
    text,
  });
  savedSource.chunkCount = idx.chunkCount || 0;
  let chunkCount = 0;
  for (const s of kb.sources) chunkCount += s.chunkCount || 0;
  kb.chunkCount = chunkCount;
  await kb.save();
  return res.status(201).json({ kb, source: savedSource, chunkCount });
}));

// 8. POST /knowledge-bases/:id/sync
router.post('/knowledge-bases/:id/sync', otovoiceLimits.ingest, asyncHandler(async (req, res) => {
  const kb = await OtoVoiceKnowledgeBase.findOne({ _id: req.params.id, userId: req.userId });
  if (!kb) return res.status(404).json({ error: 'Knowledge base not found' });
  const { sourceId } = req.body;
  const synced = [];
  const errors = [];
  const sources = kb.sources.filter(
    (s) => (!sourceId || String(s._id) === String(sourceId)) && s.type === 'url'
  );
  for (const source of sources) {
    try {
      const text = await fetchUrlText(source.url);
      source.lastSyncedAt = new Date();
      source.status = 'ready';
      source.error = undefined;
      source.contentLength = text.length;
      const idx = await indexSourceChunks({ userId: req.userId, kbId: kb._id, sourceId: String(source._id), sourceTitle: source.title || '', sourceType: source.type || 'url', text });
      source.chunkCount = idx.chunkCount || 0;
      synced.push(source._id);
    } catch (err) {
      source.lastSyncedAt = new Date();
      source.status = 'error';
      source.error = err.message || 'Sync failed';
      errors.push({ sourceId: source._id, error: source.error });
    }
  }
  await kb.save();
  let chunkCount = 0;
  for (const s of kb.sources) chunkCount += s.chunkCount || 0;
  kb.chunkCount = chunkCount;
  await kb.save();
  return res.json({ kb, synced, errors });
}));

// 9. POST /knowledge-bases/:id/search
router.post('/knowledge-bases/:id/search', asyncHandler(async (req, res) => {
  const kb = await OtoVoiceKnowledgeBase.findOne({ _id: req.params.id, userId: req.userId });
  if (!kb) return res.status(404).json({ error: 'Knowledge base not found' });
  const { query, topK = 3 } = req.body;
  if (!query || !String(query).trim()) {
    return res.status(400).json({ error: 'query is required' });
  }
  const hits = await retrieveKnowledgeChunks({
    userId: req.userId,
    kbIds: [kb._id],
    query,
    topK: Math.min(10, Math.max(1, Number(topK) || 3)),
  });
  return res.json({ query, hits });
}));

// 10. GET /contacts
router.get('/contacts', asyncHandler(async (req, res) => {
  const contacts = await OtoVoiceContact.find({ userId: req.userId })
    .sort({ lastCallAt: -1, updatedAt: -1 })
    .limit(100);
  return res.json(contacts);
}));

// 11. PUT /contacts/:phone
router.put('/contacts/:phone', asyncHandler(async (req, res) => {
  const phone = normalizePhone(req.params.phone);
  if (!phone) return res.status(400).json({ error: 'Invalid phone' });
  const workspaceId = req.body?.workspaceId || '';
  const allowed = ['name', 'company', 'email', 'timezone', 'lastOutcome', 'summary', 'keyFacts', 'objections', 'nextBestAction'];
  const set = {};
  for (const field of allowed) {
    if (field in req.body) set[field] = req.body[field];
  }
  const contact = await OtoVoiceContact.findOneAndUpdate(
    { userId: req.userId, workspaceId, phone },
    { $set: set },
    { new: true, upsert: true }
  );
  return res.json(contact);
}));

// 12. DELETE /contacts/:id
router.delete('/contacts/:id', asyncHandler(async (req, res) => {
  const contact = await OtoVoiceContact.findOneAndDelete({ _id: req.params.id, userId: req.userId });
  if (!contact) return res.status(404).json({ error: 'Contact not found' });
  return res.json({ ok: true });
}));

// 13. POST /test/scenarios/run
router.post('/test/scenarios/run', asyncHandler(async (req, res) => {
  const { agentId, scenarios, variables = {}, callerPhone = '', timezone = '' } = req.body;
  const agent = await OtoVoiceAgent.findOne({ _id: agentId, userId: req.userId });
  if (!agent) return res.status(404).json({ error: 'Agent not found' });
  const list = Array.isArray(scenarios) && scenarios.length > 0 ? scenarios : agent.scenarios;
  if (!list || list.length === 0) return res.status(400).json({ error: 'No scenarios to run' });
  const mem = await getCallerMemory(req.userId, callerPhone);
  const tz = timezone || detectTimezoneFromPhone(callerPhone);
  const result = await runScenarioSuite({
    agent,
    scenarios: list,
    userId: req.userId,
    variables,
    callerMemoryText: mem.callerMemoryText,
    lastCallSummary: mem.lastCallSummary,
    timezone: tz,
  });
  return res.json(result);
}));

export default router;
