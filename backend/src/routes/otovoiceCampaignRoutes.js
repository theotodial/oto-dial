import express from 'express';
import multer from 'multer';
import {
  OtoVoiceCampaign,
  OtoVoiceCampaignLead,
  OtoVoiceContact,
} from '../models/otovoice/index.js';
import { prepareCampaignLeads } from '../services/otovoice/campaigns/csvImport.js';
import { getCampaignStats, tickCampaignScheduler } from '../services/otovoice/campaigns/runner.js';
import OtoVoiceWallet from '../models/otovoice/OtoVoiceWallet.js';
import { hasOtoVoiceLiveAccess, otoVoiceLockPayload } from '../services/productAccessService.js';

async function rejectWithoutVoicePlan(req, res) {
  const wallet = await OtoVoiceWallet.findOne({ userId: getUserId(req) }).lean();
  if (hasOtoVoiceLiveAccess(wallet)) return false;
  res.status(402).json(otoVoiceLockPayload(wallet));
  return true;
}

const router = express.Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

const getUserId = (req) => req.user?._id ?? req.user?.id ?? req.user?.userId;

router.get('/campaigns', async (req, res, next) => {
  try {
    const campaigns = await OtoVoiceCampaign.find({ userId: getUserId(req) }).sort({ createdAt: -1 }).lean();
    const enriched = await Promise.all(campaigns.map(async (c) => {
      const stats = await getCampaignStats(c._id);
      return { ...c, stats };
    }));
    res.json(enriched);
  } catch (err) { next(err); }
});

router.post('/campaigns', async (req, res, next) => {
  try {
    const { name, agentId, callingWindow, maxConcurrency, retryConfig, simulateMode } = req.body;
    if (!name || !agentId) return res.status(400).json({ error: 'name and agentId are required' });
    const concurrency = Math.min(Math.max(Number(maxConcurrency) || 1, 1), 2);
    const campaign = await OtoVoiceCampaign.create({
      userId: getUserId(req),
      name,
      agentId,
      callingWindow,
      maxConcurrency: concurrency,
      retryConfig,
      simulateMode: simulateMode === true,
      status: 'draft',
    });
    res.status(201).json(campaign);
  } catch (err) { next(err); }
});

router.get('/campaigns/:id', async (req, res, next) => {
  try {
    const campaign = await OtoVoiceCampaign.findOne({ _id: req.params.id, userId: getUserId(req) });
    if (!campaign) return res.status(404).json({ error: 'Campaign not found' });
    const stats = await getCampaignStats(campaign._id);
    const query = { campaignId: campaign._id, userId: getUserId(req) };
    if (req.query.status) query.status = req.query.status;
    const leads = await OtoVoiceCampaignLead.find(query).limit(200).sort({ createdAt: -1 });
    res.json({ campaign, stats, leads });
  } catch (err) { next(err); }
});

router.delete('/campaigns/:id', async (req, res, next) => {
  try {
    const campaign = await OtoVoiceCampaign.findOneAndDelete({ _id: req.params.id, userId: getUserId(req) });
    if (!campaign) return res.status(404).json({ error: 'Campaign not found' });
    await OtoVoiceCampaignLead.deleteMany({ campaignId: campaign._id, userId: getUserId(req) });
    res.json({ ok: true });
  } catch (err) { next(err); }
});

router.post('/campaigns/:id/import', upload.single('file'), async (req, res, next) => {
  try {
    const campaign = await OtoVoiceCampaign.findOne({ _id: req.params.id, userId: getUserId(req) });
    if (!campaign) return res.status(404).json({ error: 'Campaign not found' });

    let rawCsv = req.body?.rawCsv;
    let mapping = req.body?.mapping;

    if (req.file) {
      rawCsv = req.file.buffer.toString('utf-8');
      if (req.body.mapping && typeof req.body.mapping === 'string') {
        try { mapping = JSON.parse(req.body.mapping); } catch {}
      }
    }

    if (!rawCsv) return res.status(400).json({ error: 'file or rawCsv is required' });

    const parsed = prepareCampaignLeads({ rawCsv, mapping });
    const leads = parsed.leads || [];
    let imported = 0;
    let skippedInvalid = parsed.skippedInvalid || 0;
    let duplicatesRemoved = parsed.duplicatesRemoved || 0;
    let dncSkipped = 0;

    for (const lead of leads) {
      const dnc = await OtoVoiceContact.findOne({ userId: getUserId(req), phone: lead.phone, dnc: true });
      if (dnc) { dncSkipped++; continue; }
      try {
        await OtoVoiceCampaignLead.create({
          ...lead,
          campaignId: campaign._id,
          userId: getUserId(req),
          status: 'queued',
          attempts: 0,
        });
        imported++;
      } catch (err) {
        if (err.code === 11000) { duplicatesRemoved++; continue; }
        throw err;
      }
    }

    const stats = await getCampaignStats(campaign._id);
    res.status(201).json({ imported, skippedInvalid, duplicatesRemoved, dncSkipped, stats });
  } catch (err) { next(err); }
});

router.post('/campaigns/:id/start', async (req, res, next) => {
  try {
    if (await rejectWithoutVoicePlan(req, res)) return;
    const campaign = await OtoVoiceCampaign.findOneAndUpdate(
      { _id: req.params.id, userId: getUserId(req) },
      { $set: { status: 'running', startedAt: new Date() } },
      { new: true }
    );
    if (!campaign) return res.status(404).json({ error: 'Campaign not found' });
    tickCampaignScheduler().catch(() => {});
    const stats = await getCampaignStats(campaign._id);
    res.json({ campaign, stats });
  } catch (err) { next(err); }
});

router.post('/campaigns/:id/pause', async (req, res, next) => {
  try {
    const campaign = await OtoVoiceCampaign.findOneAndUpdate(
      { _id: req.params.id, userId: getUserId(req) },
      { $set: { status: 'paused', pausedAt: new Date() } },
      { new: true }
    );
    if (!campaign) return res.status(404).json({ error: 'Campaign not found' });
    const stats = await getCampaignStats(campaign._id);
    res.json({ campaign, stats });
  } catch (err) { next(err); }
});

router.post('/campaigns/:id/resume', async (req, res, next) => {
  try {
    if (await rejectWithoutVoicePlan(req, res)) return;
    const campaign = await OtoVoiceCampaign.findOneAndUpdate(
      { _id: req.params.id, userId: getUserId(req) },
      { $set: { status: 'running' } },
      { new: true }
    );
    if (!campaign) return res.status(404).json({ error: 'Campaign not found' });
    tickCampaignScheduler().catch(() => {});
    const stats = await getCampaignStats(campaign._id);
    res.json({ campaign, stats });
  } catch (err) { next(err); }
});

router.post('/campaigns/:id/stop', async (req, res, next) => {
  try {
    const campaign = await OtoVoiceCampaign.findOneAndUpdate(
      { _id: req.params.id, userId: getUserId(req) },
      { $set: { status: 'stopped', stoppedAt: new Date() } },
      { new: true }
    );
    if (!campaign) return res.status(404).json({ error: 'Campaign not found' });
    await OtoVoiceCampaignLead.updateMany(
      { campaignId: campaign._id, userId: getUserId(req), status: 'calling' },
      { $set: { status: 'failed', leaseExpiresAt: null, lastError: 'Emergency stopped' } }
    );
    const stats = await getCampaignStats(campaign._id);
    res.json({ campaign, stats });
  } catch (err) { next(err); }
});

router.get('/campaigns/:id/export', async (req, res, next) => {
  try {
    const campaign = await OtoVoiceCampaign.findOne({ _id: req.params.id, userId: getUserId(req) });
    if (!campaign) return res.status(404).json({ error: 'Campaign not found' });
    const leads = await OtoVoiceCampaignLead.find({ campaignId: campaign._id, userId: getUserId(req) }).lean();
    const headers = ['phone','firstName','company','email','timezone','status','attempts','outcome','lastDialedAt'];
    const escape = (v) => {
      if (v == null) return '';
      const s = String(v);
      if (s.includes(',') || s.includes('"') || s.includes('\n')) return `"${s.replace(/"/g, '""')}"`;
      return s;
    };
    const lines = [headers.join(',')];
    for (const l of leads) lines.push(headers.map(h => escape(l[h])).join(','));
    const csv = lines.join('\r\n');
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename="campaign-${campaign._id}-leads.csv"`);
    res.send(csv);
  } catch (err) { next(err); }
});

export default router;
