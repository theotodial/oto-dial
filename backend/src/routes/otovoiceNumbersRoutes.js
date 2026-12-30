import express from 'express';
import mongoose from 'mongoose';
import Stripe from 'stripe';
import { OtoVoiceAgent, OtoVoiceWallet } from '../models/otovoice/index.js';
import OtoVoiceNumber from '../models/otovoice/OtoVoiceNumber.js';
import { searchNumbers, confirmAvailable, provisionNumber, releaseNumber, planNumbersInUse, numbersEnabled, toNanpE164, setCallerName, numberTrust } from '../services/otovoice/numbers/provisioning.js';
import { canProvisionNumber } from '../services/otovoice/billing/metering.js';
import { NUMBER_ADDONS, priceIdFor } from '../services/otovoice/billing/config.js';
import { otovoiceLimits } from '../services/otovoice/utils/rateLimits.js';
import { hasOtoVoiceLiveAccess, otoVoiceLockPayload } from '../services/productAccessService.js';
import { acquireOtoVoiceNumberLock, countOccupiedOtoVoiceNumbers, otoVoiceNumberCap, releaseOtoVoiceNumberLock } from '../services/otovoice/numbers/provisioningLock.js';

/**
 * OTO Voice phone numbers (mounted in /api/otovoice behind authenticateUser):
 * search -> buy (plan-included, or $/mo add-on through Stripe Checkout) -> auto-route to an agent -> release.
 */
let stripeSingleton = null;
const defaultStripe = () => {
  if (!process.env.STRIPE_SECRET_KEY) return null;
  if (!stripeSingleton) stripeSingleton = new Stripe(process.env.STRIPE_SECRET_KEY);
  return stripeSingleton;
};
const publicBase = () => String(process.env.OTOVOICE_PUBLIC_URL || process.env.FRONTEND_URL || 'https://otodial.com').trim().replace(/\/+$/, '');
const addonFor = (type) => NUMBER_ADDONS.find((a) => a.key === (type === 'toll_free' ? 'num_tollfree' : 'num_local'));

export function numberView(n) {
  return {
    id: String(n._id), phoneNumber: n.phoneNumber, numberType: n.numberType, countryCode: n.countryCode, source: n.source,
    status: n.status, region: n.region || '', error: n.error || '', agentId: n.agentId ? String(n.agentId) : null,
    monthlyUsd: n.source === 'addon' ? addonFor(n.numberType)?.monthlyUsd || 0 : 0, activatedAt: n.activatedAt, createdAt: n.createdAt,
      trust: numberTrust(n),
  };
}

export function createNumbersRouter(deps = {}) {
  const N = deps.OtoVoiceNumber || OtoVoiceNumber;
  const W = deps.OtoVoiceWallet || OtoVoiceWallet;
  const A = deps.OtoVoiceAgent || OtoVoiceAgent;
  const getStripe = deps.getStripe || defaultStripe;
  const env = deps.env || process.env;
  const search = deps.searchNumbers || searchNumbers;
  const confirm = deps.confirmAvailable || confirmAvailable;
  const provision = deps.provisionNumber || provisionNumber;
  const release = deps.releaseNumber || releaseNumber;
  const router = express.Router();
  const h = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

  const offer = async (userId) => {
    const wallet = await W.findOne({ userId }).lean();
    const used = await planNumbersInUse(userId, N);
    const quota = canProvisionNumber(wallet, used);
    return {
      enabled: (deps.numbersEnabled || numbersEnabled)(env),
      plan: wallet?.plan || 'none',
      includedQuota: quota.quota,
      includedUsed: used,
      includedAvailable: quota.allowed,
      addons: NUMBER_ADDONS.map((a) => ({ type: a.key === 'num_tollfree' ? 'toll_free' : 'local', monthlyUsd: a.monthlyUsd, available: Boolean(priceIdFor(a.priceEnv, env)) && Boolean(getStripe()) })),
    };
  };

  router.get('/numbers/owned', h(async (req, res) => {
    const list = await N.find({ userId: req.userId, status: { $ne: 'released' } }).sort({ createdAt: -1 }).lean();
    res.json({ numbers: list.map(numberView), offer: await offer(req.userId) });
  }));

  router.get('/numbers/available', otovoiceLimits.preview, h(async (req, res) => {
    const out = await search({ country: req.query.country, type: req.query.type, areaCode: req.query.areaCode, contains: req.query.contains });
    if (!out.ok) return res.status(out.status || 502).json({ error: out.error, message: out.error === 'carrier_not_configured' ? 'Number search is not available right now.' : 'Could not search numbers right now. Try again.' });
    res.json({ numbers: out.numbers, offer: await offer(req.userId) });
  }));

  router.post('/numbers/purchase', otovoiceLimits.phone, h(async (req, res) => {
    const userId = req.userId;
    const phoneNumber = toNanpE164(req.body?.phoneNumber);
    const type = req.body?.type === 'toll_free' ? 'toll_free' : 'local';
    const country = req.body?.country === 'CA' ? 'CA' : 'US';
    if (!phoneNumber) return res.status(400).json({ error: 'invalid_number', message: 'Pick a US or Canada number from the search results.' });
    let agentId = null;
    if (req.body?.agentId) {
      if (!mongoose.isValidObjectId(req.body.agentId)) return res.status(404).json({ error: 'agent_not_found' });
      const agent = await A.findOne({ _id: req.body.agentId, userId }).select('_id').lean();
      if (!agent) return res.status(404).json({ error: 'agent_not_found' });
      agentId = agent._id;
    }
    const walletForCap = await W.findOne({ userId }).lean();
    if (!hasOtoVoiceLiveAccess(walletForCap)) {
      return res.status(402).json(otoVoiceLockPayload(walletForCap));
    }
    const occupied = await (deps.countOccupiedOtoVoiceNumbers || countOccupiedOtoVoiceNumbers)(userId, N);
    const cap = otoVoiceNumberCap(walletForCap);
    if (occupied >= cap) {
      return res.status(409).json({ error: 'OTOVOICE_NUMBER_LIMIT', code: 'OTOVOICE_NUMBER_LIMIT', message: 'OTO Voice allows 1 active number unless an admin raises the limit.' });
    }
    const pending = await N.countDocuments({ userId, status: { $in: ['provisioning', 'pending_payment'] }, createdAt: { $gte: new Date(Date.now() - 30 * 60 * 1000) } });
    if (pending >= 3) return res.status(429).json({ error: 'too_many_pending', message: 'Finish or cancel your pending number purchases first.' });
    const available = await confirm(phoneNumber, { country, type });
    if (!available) return res.status(409).json({ error: 'not_available', message: 'That number is no longer available. Search again.' });
    const o = await offer(userId);
    if (!o.enabled) return res.status(503).json({ error: 'numbers_not_configured', message: 'Number purchase is not available right now.' });

    let lock = null;
    try {
      const acquired = await (deps.acquireOtoVoiceNumberLock || acquireOtoVoiceNumberLock)({
        tenantId: userId,
        idempotencyKey: req.body?.idempotencyKey || req.headers['idempotency-key'],
        phoneNumber,
        wallet: walletForCap,
        NumberModel: N,
        ...(deps.Lock ? { Lock: deps.Lock } : {}),
      });
      lock = acquired.lock;
    } catch (err) {
      if (err?.status) return res.status(err.status).json({ error: err.code, code: err.code, message: err.message });
      if (!deps.Lock && process.env.NODE_ENV === 'test') lock = null;
      else throw err;
    }

    if (o.includedAvailable) {
      const doc = await N.create({ userId, phoneNumber, numberType: type, countryCode: country, source: 'plan', status: 'provisioning', region: available.region, agentId });
      const r = await provision(doc._id, { lock, acquireLock: false });
      const fresh = await N.findById(doc._id).lean();
      if (!r.ok) {
        if (lock?._id) await (deps.releaseOtoVoiceNumberLock || releaseOtoVoiceNumberLock)(lock._id, 'rolled_back', r.error).catch(() => {});
        return res.status(r.status || 502).json({ error: r.error, message: fresh?.error || 'Could not buy that number. Pick another one.', number: fresh ? numberView(fresh) : null });
      }
      return res.json({ ok: true, included: true, number: numberView(fresh) });
    }

    const addon = addonFor(type);
    const priceId = priceIdFor(addon.priceEnv, env);
    const stripe = getStripe();
    if (!priceId || !stripe) {
      if (lock?._id) await (deps.releaseOtoVoiceNumberLock || releaseOtoVoiceNumberLock)(lock._id, 'rolled_back', 'no_plan').catch(() => {});
      return res.status(402).json({ error: o.includedQuota ? 'number_quota_reached' : 'OTOVOICE_PLAN_REQUIRED', code: o.includedQuota ? 'OTOVOICE_NUMBER_LIMIT' : 'OTOVOICE_PLAN_REQUIRED', message: o.includedQuota ? `Your plan includes ${o.includedQuota} number${o.includedQuota > 1 ? 's' : ''}. Upgrade your plan in Billing to add more.` : 'OTO DIAL and OTO Voice are billed separately. Subscribe or top up to activate this product.' });
    }
    const wallet = await W.findOneAndUpdate({ userId }, { $setOnInsert: { userId, balanceUsd: 0, billingMode: 'payg' } }, { new: true, upsert: true });
    let customerId = wallet.stripeCustomerId;
    if (!customerId) {
      const user = req.user || {};
      const customer = await stripe.customers.create(
        { email: user.email || undefined, name: user.name || user.fullName || undefined, metadata: { app: 'otovoice', otovoiceUserId: String(userId) } },
        { idempotencyKey: `otovoice-customer-${userId}` }
      );
      customerId = customer.id;
      await W.updateOne({ _id: wallet._id, stripeCustomerId: { $in: ['', null] } }, { $set: { stripeCustomerId: customerId } });
    }
    const doc = await N.create({ userId, phoneNumber, numberType: type, countryCode: country, source: 'addon', status: 'pending_payment', region: available.region, agentId });
    const meta = { app: 'otovoice', otovoiceUserId: String(userId), kind: 'number_addon', otovoiceNumberId: String(doc._id), phoneNumber, numberType: type, envName: addon.priceEnv };
    try {
      const session = await stripe.checkout.sessions.create({
        mode: 'subscription',
        customer: customerId,
        client_reference_id: String(userId),
        line_items: [{ price: priceId, quantity: 1 }],
        metadata: meta,
        subscription_data: { metadata: { ...meta, purchaseType: 'otovoice_number', isAddon: 'true' }, description: `OTO Voice number ${phoneNumber}` },
        success_url: `${publicBase()}/otovoice?number=success`,
        cancel_url: `${publicBase()}/otovoice?number=cancelled`,
      });
      await N.updateOne({ _id: doc._id }, { $set: { stripeCheckoutSessionId: session.id } });
      return res.json({ ok: true, included: false, checkoutUrl: session.url, number: numberView({ ...doc.toObject(), stripeCheckoutSessionId: session.id }) });
    } catch (err) {
      await N.updateOne({ _id: doc._id }, { $set: { status: 'failed', error: 'Checkout could not start.' } });
      if (lock?._id) await (deps.releaseOtoVoiceNumberLock || releaseOtoVoiceNumberLock)(lock._id, 'rolled_back', 'checkout_failed').catch(() => {});
      console.error('[OtoVoice Numbers] checkout failed:', err.message);
      return res.status(502).json({ error: 'checkout_failed', message: 'Could not start checkout. Please try again.' });
    }
  }));

  // A paid add-on whose number got taken can be re-pointed at another number without paying again.
  router.post('/numbers/:id/retry', otovoiceLimits.phone, h(async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ error: 'not_found' });
    const doc = await N.findOne({ _id: req.params.id, userId: req.userId }).lean();
    if (!doc || doc.status !== 'failed') return res.status(404).json({ error: 'not_found' });
    if (doc.source === 'addon' && !doc.stripeSubscriptionId) return res.status(409).json({ error: 'not_paid', message: 'This purchase was never paid. Start a new one.' });
    const phoneNumber = toNanpE164(req.body?.phoneNumber || doc.phoneNumber);
    const available = phoneNumber ? await confirm(phoneNumber, { country: doc.countryCode, type: doc.numberType }) : null;
    if (!available) return res.status(409).json({ error: 'not_available', message: 'That number is no longer available. Search again and pick another.' });
    if (doc.source === 'plan') {
      const used = await planNumbersInUse(req.userId, N);
      const wallet = await W.findOne({ userId: req.userId }).lean();
      if (!canProvisionNumber(wallet, used).allowed) return res.status(402).json({ error: 'number_quota_reached' });
    }
    await N.updateOne({ _id: doc._id }, { $set: { phoneNumber, region: available.region, status: 'provisioning', error: '' } });
    const r = await provision(doc._id);
    const fresh = await N.findById(doc._id).lean();
    if (!r.ok) return res.status(502).json({ error: r.error, message: fresh?.error, number: numberView(fresh) });
    res.json({ ok: true, number: numberView(fresh) });
  }));

  router.put('/numbers/:id/caller-name', otovoiceLimits.phone, h(async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ error: 'not_found' });
    const doc = await N.findOne({ _id: req.params.id, userId: req.userId }).select('_id').lean();
    if (!doc) return res.status(404).json({ error: 'not_found' });
    const r = await (deps.setCallerName || setCallerName)(doc._id, req.body?.callerName, deps.numberDeps || {});
    if (!r.ok) return res.status(r.error === 'not_active' ? 409 : r.error === 'carrier_rejected' ? 502 : 400).json(r);
    const fresh = await N.findById(doc._id).lean();
    res.json({ ok: true, number: numberView(fresh) });
  }));

  router.delete('/numbers/:id', h(async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ error: 'not_found' });
    const doc = await N.findOne({ _id: req.params.id, userId: req.userId }).lean();
    if (!doc || doc.status === 'released') return res.status(404).json({ error: 'not_found' });
    if (doc.stripeSubscriptionId) {
      const stripe = getStripe();
      if (!stripe) return res.status(503).json({ error: 'billing_not_configured' });
      try {
        await stripe.subscriptions.cancel(doc.stripeSubscriptionId);
      } catch (err) {
        if (err?.code !== 'resource_missing') return res.status(502).json({ error: 'cancel_failed', message: 'Could not stop the monthly charge. Try again.' });
      }
    }
    const r = await release(doc._id);
    if (!r.ok) return res.status(502).json({ error: r.error, message: 'The carrier did not release the number yet. Try again in a minute.' });
    res.json({ ok: true });
  }));

  return router;
}

export default createNumbersRouter();
