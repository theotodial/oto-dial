/**
 * FreeSWITCH -> backend internal endpoints (loopback only + shared token).
 *   POST /api/internal/freeswitch/directory   mod_xml_curl directory binding (SIP auth for WSS users)
 *   GET  /api/internal/freeswitch/status       engine status for the watchdog / health checks
 */
import express from "express";
import User from "../models/User.js";
import {
  credentialWindow,
  fsSettings,
  isFreeswitchEnabledForUser,
  isObjectIdString,
  safeTokenEqual,
  sipPasswordFor,
} from "../services/freeswitch/fsSettings.js";
import { getFsStatus } from "../services/freeswitch/fsTelephonyService.js";

const router = express.Router();

const NOT_FOUND =
  '<?xml version="1.0" encoding="UTF-8" standalone="no"?>\n' +
  '<document type="freeswitch/xml"><section name="result"><result status="not found"/></section></document>';

const xmlEsc = (s) =>
  String(s).replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[c]);

function isLoopback(req) {
  const ip = String(req.socket?.remoteAddress || "");
  return ip === "127.0.0.1" || ip === "::1" || ip === "::ffff:127.0.0.1";
}

function guard(req, res, next) {
  // Direct socket peer must be loopback (FreeSWITCH runs on this host). X-Forwarded-For is ignored,
  // and nginx never proxies /api/internal (requests through nginx carry a forwarded header => reject).
  if (!isLoopback(req) || req.get("x-forwarded-for") || req.get("x-real-ip")) {
    return res.status(404).end();
  }
  const token = req.get("x-otodial-fs-token") || req.query.token || req.body?.token;
  if (!safeTokenEqual(token, fsSettings().xmlCurlToken)) return res.status(404).end();
  return next();
}

router.post("/directory", guard, async (req, res) => {
  res.type("text/xml");
  try {
    const b = req.body || {};
    const user = String(b.user || "").trim();
    const domain = String(b.domain || "").trim();
    const s = fsSettings();
    if (b.section !== "directory" || !user || !isObjectIdString(user) || domain !== s.sipDomain) {
      return res.send(NOT_FOUND);
    }
    if (!isFreeswitchEnabledForUser(user)) return res.send(NOT_FOUND);
    const u = await User.findById(user).select("status mode").lean();
    if (!u || u.status !== "active" || u.mode === "campaign") return res.send(NOT_FOUND);
    const w = credentialWindow();
    const password = sipPasswordFor(user, w.index);
    const xml = `<?xml version="1.0" encoding="UTF-8" standalone="no"?>
<document type="freeswitch/xml">
  <section name="directory">
    <domain name="${xmlEsc(s.sipDomain)}">
      <params>
        <param name="dial-string" value="{^^:sip_invite_domain=\${dialed_domain}:presence_id=\${dialed_user}@\${dialed_domain}}\${sofia_contact(webrtc/\${dialed_user}@\${dialed_domain})}"/>
      </params>
      <user id="${xmlEsc(user)}">
        <params>
          <param name="password" value="${xmlEsc(password)}"/>
        </params>
        <variables>
          <variable name="user_context" value="otodial_out"/>
          <variable name="otodial_user_id" value="${xmlEsc(user)}"/>
          <variable name="toll_allow" value=""/>
          <variable name="accountcode" value="${xmlEsc(user)}"/>
        </variables>
      </user>
    </domain>
  </section>
</document>`;
    return res.send(xml);
  } catch (e) {
    console.warn("[FS] directory lookup failed", e?.message || e);
    return res.send(NOT_FOUND);
  }
});

router.get("/status", guard, (req, res) => {
  res.json({ ok: true, ...getFsStatus() });
});

export default router;
