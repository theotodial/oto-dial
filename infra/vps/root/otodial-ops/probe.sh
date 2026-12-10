set -u
cd /var/www/oto-dial/backend
cat > probe_pt40u.mjs <<'JS'
import 'dotenv/config';
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
const BASE = 'https://otodial.com';
await mongoose.connect(process.env.MONGODB_URI || process.env.MONGO_URI);
const db = mongoose.connection.db;
const ts = Date.now();
const pw = crypto.randomBytes(18).toString('base64url') + 'aA1!';
const hash = await bcrypt.hash(pw, 10);
const mk = (kind, extra) => ({ email: `zz-probe-${kind}-${ts}@example.invalid`, password: hash, name: `ZZ TEST probe ${kind} (auto-delete)`, firstName: 'ZZ', lastName: 'TEST', status: 'active', role: 'user', isEmailVerified: true, createdAt: new Date(), updatedAt: new Date(), ...extra });
const uDoc = mk('user'); const aDoc = mk('admin', { role: 'admin', adminRoles: ['support'] });
const created = { users: [], tickets: [] };
const out = {};
try {
  const ur = await db.collection('users').insertOne(uDoc); created.users.push(ur.insertedId);
  const ar = await db.collection('users').insertOne(aDoc); created.users.push(ar.insertedId);
  const login = async (e) => { const r = await fetch(BASE + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: e, password: pw }) }); const j = await r.json().catch(() => ({})); return { status: r.status, token: j.token }; };
  const lu = await login(uDoc.email); const la = await login(aDoc.email);
  out.login = { user: lu.status, admin: la.status };
  const H = (t) => ({ 'content-type': 'application/json', authorization: 'Bearer ' + t });
  const pr = await fetch(BASE + '/api/support/tickets', { method: 'POST', headers: H(lu.token), body: JSON.stringify({ issueType: 'general', subject: 'General support', message: 'ZZ TEST - automated support-pipeline probe (pt40u). Safe to ignore; auto-deleted.' }) });
  const pj = await pr.json().catch(() => ({}));
  out.create = { status: pr.status, id: pj?.ticket?.id, err: pj?.error };
  if (pj?.ticket?.id) created.tickets.push(pj.ticket.id);
  const gl = await fetch(BASE + '/api/support/tickets', { headers: H(lu.token) }); const gj = await gl.json().catch(() => ({}));
  out.userList = { status: gl.status, containsNew: JSON.stringify(gj).includes(pj?.ticket?.id || 'x-none') };
  const al = await fetch(BASE + '/api/admin/support?page=1&limit=5', { headers: H(la.token) }); const aj = await al.json().catch(() => ({}));
  out.adminList = { status: al.status, cacheControl: al.headers.get('cache-control'), first: aj?.tickets?.[0]?.id, firstSubject: aj?.tickets?.[0]?.subject, containsNew: (aj?.tickets || []).some((t) => String(t.id) === String(pj?.ticket?.id)), total: aj?.pagination?.total, err: aj?.error };
  const st = await fetch(BASE + '/api/admin/support/stats', { headers: H(la.token) }); const sj = await st.json().catch(() => ({}));
  out.adminStats = { status: st.status, stats: sj.stats };
  const nc = await fetch(BASE + '/api/admin/nav-counts', { headers: H(la.token) }); out.navCountsStatus = nc.status;
} catch (e) { out.error = String(e && e.message || e); }
finally {
  const tids = created.tickets.map((i) => new mongoose.Types.ObjectId(String(i)));
  const r1 = tids.length ? await db.collection('supporttickets').deleteMany({ _id: { $in: tids } }) : { deletedCount: 0 };
  const r2 = tids.length ? await db.collection('adminnotifications').deleteMany({ sourceId: { $in: tids } }) : { deletedCount: 0 };
  const r3 = await db.collection('users').deleteMany({ email: { $in: [uDoc.email, aDoc.email] } });
  out.cleanup = { tickets: r1.deletedCount, notifications: r2.deletedCount, users: r3.deletedCount };
  console.log(JSON.stringify(out, null, 1));
  await mongoose.disconnect();
}
JS
node probe_pt40u.mjs 2>&1 | grep -v -E "MONGOOSE|trace-warn|^\[mongo\]" | cut -c1-600; rm -f probe_pt40u.mjs
ls node_modules | grep -c '^bcryptjs$'
