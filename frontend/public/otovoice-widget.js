/*! OTO Voice website call widget - https://otodial.com/otovoice
 * <script src="https://otodial.com/otovoice-widget.js" data-key="ovw_..." async></script>
 * Plain WebRTC to the OTO Voice engine (Pipecat SmallWebRTC). No cookies, no tracking, no third-party code.
 */
(function () {
  "use strict";
  var script = document.currentScript || (function () { var s = document.querySelectorAll("script[data-key]"); return s[s.length - 1]; })();
  if (!script || window.__otovoiceWidget) return;
  var key = script.getAttribute("data-key") || "";
  if (!/^ovw_[a-f0-9]{32}$/.test(key)) { console.warn("[OTO Voice] widget: missing or invalid data-key"); return; }
  window.__otovoiceWidget = true;
  var BASE = new URL(script.src, location.href).origin;
  var API = BASE + "/api/otovoice-public/widget/" + key;

  var host = document.createElement("div");
  host.setAttribute("data-otovoice", "");
  var root = host.attachShadow ? host.attachShadow({ mode: "open" }) : host;
  var cfg = null, pc = null, mic = null, dc = null, audio = null, pcId = null, timer = null, started = 0, ending = false;

  function el(tag, attrs, text) {
    var e = document.createElement(tag);
    for (var k in attrs || {}) e.setAttribute(k, attrs[k]);
    if (text) e.textContent = text;
    return e;
  }

  function render() {
    var color = cfg.color || "#2563eb";
    var side = cfg.position === "left" ? "left" : "right";
    var css = el("style");
    css.textContent =
      ":host{all:initial}" +
      ".w{position:fixed;bottom:20px;" + side + ":20px;z-index:2147483000;font:14px/1.4 -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#0f172a}" +
      ".btn{display:flex;align-items:center;gap:8px;border:0;border-radius:999px;padding:12px 18px;background:" + color + ";color:#fff;font-weight:600;font-size:15px;cursor:pointer;box-shadow:0 8px 24px rgba(0,0,0,.18)}" +
      ".btn:focus-visible{outline:3px solid #93c5fd;outline-offset:2px}" +
      ".panel{width:290px;max-width:calc(100vw - 40px);background:#fff;border-radius:16px;box-shadow:0 12px 36px rgba(0,0,0,.22);padding:16px;margin-bottom:10px}" +
      ".row{display:flex;align-items:center;justify-content:space-between;gap:8px}" +
      ".name{font-weight:700;font-size:15px}.st{color:#475569;font-size:13px;margin-top:2px}" +
      ".cap{margin-top:10px;max-height:120px;overflow:auto;font-size:13px;color:#334155;background:#f1f5f9;border-radius:10px;padding:8px 10px;min-height:20px}" +
      ".end{border:0;border-radius:999px;padding:10px 16px;background:#ef4444;color:#fff;font-weight:600;cursor:pointer}" +
      ".mute{border:1px solid #cbd5e1;border-radius:999px;padding:9px 14px;background:#fff;cursor:pointer;font-weight:600;color:#0f172a}" +
      ".dot{width:9px;height:9px;border-radius:50%;background:#94a3b8;display:inline-block;margin-right:6px}.on .dot{background:#22c55e}" +
      ".pw{font-size:11px;color:#94a3b8;margin-top:8px;text-align:center}";
    var wrap = el("div", { class: "w", role: "region", "aria-label": "Voice assistant" });
    var panel = el("div", { class: "panel", hidden: "" });
    var top = el("div", { class: "row" });
    var who = el("div");
    who.appendChild(el("div", { class: "name" }, cfg.agentName || "Assistant"));
    var st = el("div", { class: "st", "aria-live": "polite" }, "");
    who.appendChild(st);
    top.appendChild(who);
    panel.appendChild(top);
    var cap = el("div", { class: "cap", "aria-live": "polite" }, "");
    panel.appendChild(cap);
    var actions = el("div", { class: "row", style: "margin-top:12px" });
    var mute = el("button", { class: "mute", type: "button" }, "Mute");
    var end = el("button", { class: "end", type: "button" }, "End call");
    actions.appendChild(mute);
    actions.appendChild(end);
    panel.appendChild(actions);
    panel.appendChild(el("div", { class: "pw" }, "Voice AI by OTO Voice"));
    var btn = el("button", { class: "btn", type: "button", "aria-label": cfg.buttonLabel || "Talk to us" });
    btn.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="23"/></svg>';
    btn.appendChild(document.createTextNode(cfg.buttonLabel || "Talk to us"));
    wrap.appendChild(panel);
    wrap.appendChild(btn);
    root.appendChild(css);
    root.appendChild(wrap);
    ui = { panel: panel, st: st, cap: cap, btn: btn, mute: mute, end: end, wrap: wrap };
    btn.addEventListener("click", function () { if (!pc) start(); });
    end.addEventListener("click", function () { stop("Call ended."); });
    mute.addEventListener("click", function () {
      if (!mic) return;
      var t = mic.getAudioTracks()[0];
      t.enabled = !t.enabled;
      mute.textContent = t.enabled ? "Mute" : "Unmute";
    });
  }
  var ui = null;

  function status(text, live) {
    ui.st.textContent = text;
    ui.wrap.classList.toggle("on", !!live);
  }
  function caption(role, text) {
    if (!text) return;
    var line = (role === "user" ? "You: " : "") + text;
    var last = ui.cap.lastChild;
    if (last && last.getAttribute("data-r") === role && !last.getAttribute("data-closed")) last.textContent += " " + text;
    else { var d = el("div", { "data-r": role }, line); ui.cap.appendChild(d); }
    while (ui.cap.childNodes.length > 8) ui.cap.removeChild(ui.cap.firstChild);
    ui.cap.scrollTop = ui.cap.scrollHeight;
  }
  function closeLine() { var last = ui.cap.lastChild; if (last) last.setAttribute("data-closed", "1"); }

  function patch(cands) {
    if (!pcId || !cands.length) return;
    fetch(API + "/offer", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pc_id: pcId, candidates: cands }) }).catch(function () {});
  }

  function friendly(code, body) {
    if (body && body.message) return body.message;
    if (code === 403) return "This assistant isn't enabled for this website.";
    if (code === 429) return "Too many calls right now. Please try again later.";
    return "Voice is unavailable right now. Please try again later.";
  }

  function start() {
    ending = false;
    ui.panel.hidden = false;
    ui.btn.hidden = true;
    ui.cap.textContent = "";
    status("Connecting…");
    audio = document.createElement("audio");
    audio.autoplay = true;
    audio.setAttribute("playsinline", "");
    try { audio.play().catch(function () {}); } catch (e) {}
    navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }).then(function (stream) {
      mic = stream;
      pc = new RTCPeerConnection({ iceServers: cfg.iceServers || [] });
      stream.getTracks().forEach(function (t) { pc.addTrack(t, stream); });
      dc = pc.createDataChannel("chat", { ordered: true });
      dc.onopen = function () {
        dc.send(JSON.stringify({ label: "rtvi-ai", type: "client-ready", id: Math.random().toString(36).slice(2, 10), data: { version: "1.2.0", about: { library: "otovoice-widget" } } }));
      };
      dc.onmessage = function (m) {
        var d;
        try { d = JSON.parse(m.data); } catch (e) { return; }
        var ev = d && d.type === "server-message" ? d.data : null;
        if (!ev) return;
        if (ev.type === "ready") { status("Connected · listening", true); started = Date.now(); tick(); }
        else if (ev.type === "transcript") { closeLine(); caption("user", ev.text); closeLine(); }
        else if (ev.type === "agent_text") caption("agent", ev.text);
        else if (ev.type === "bot_stopped") closeLine();
        else if (ev.type === "handoff") { closeLine(); caption("system", (ev.agent || "A specialist") + " joined the call"); closeLine(); }
      };
      pc.ontrack = function (e) {
        if (e.track.kind !== "audio") return;
        audio.srcObject = (e.streams && e.streams[0]) || new MediaStream([e.track]);
        try { var r = e.receiver; if ("jitterBufferTarget" in r) r.jitterBufferTarget = 0; } catch (x) {}
        audio.play().catch(function () { status("Tap the page to hear the assistant."); });
      };
      var pending = [];
      pc.onicecandidate = function (e) {
        if (!e.candidate) return;
        var c = { candidate: e.candidate.candidate, sdp_mid: e.candidate.sdpMid, sdp_mline_index: e.candidate.sdpMLineIndex };
        if (pcId) patch([c]); else pending.push(c);
      };
      pc.onconnectionstatechange = function () {
        if (!pc) return;
        if (pc.connectionState === "connected" && !started) status("Connected", true);
        if (pc.connectionState === "failed") stop("Couldn't connect on this network.");
        if (pc.connectionState === "closed" || pc.connectionState === "disconnected") { if (!ending) setTimeout(function () { if (pc && pc.connectionState !== "connected") stop("Call ended."); }, 3000); }
      };
      return pc.createOffer().then(function (o) { return pc.setLocalDescription(o); }).then(function () {
        return new Promise(function (resolve) {
          if (pc.iceGatheringState === "complete") return resolve();
          var t = setTimeout(resolve, 1500);
          pc.addEventListener("icegatheringstatechange", function () { if (pc && pc.iceGatheringState === "complete") { clearTimeout(t); resolve(); } });
        });
      }).then(function () {
        var gathered = pc.iceGatheringState === "complete";
        return fetch(API + "/offer", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sdp: pc.localDescription.sdp, type: "offer" }) }).then(function (r) {
          return r.json().catch(function () { return {}; }).then(function (b) {
            if (!r.ok) throw { code: r.status, body: b };
            pcId = b.pc_id;
            return pc.setRemoteDescription({ type: "answer", sdp: b.sdp }).then(function () { if (!gathered) patch(pending.splice(0)); else pending = []; });
          });
        });
      });
    }).catch(function (err) {
      if (err && err.name === "NotAllowedError") return stop("Microphone permission is needed to talk.");
      stop(friendly(err && err.code, err && err.body));
    });
  }

  function tick() {
    if (timer) clearInterval(timer);
    timer = setInterval(function () {
      if (!started) return;
      var s = Math.floor((Date.now() - started) / 1000);
      status("Connected · " + Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0"), true);
    }, 1000);
  }

  function stop(msg) {
    ending = true;
    if (timer) clearInterval(timer);
    timer = null;
    started = 0;
    try { if (dc) dc.close(); } catch (e) {}
    try { if (pc) pc.close(); } catch (e) {}
    try { if (mic) mic.getTracks().forEach(function (t) { t.stop(); }); } catch (e) {}
    try { if (audio) { audio.pause(); audio.srcObject = null; } } catch (e) {}
    pc = null; dc = null; mic = null; pcId = null;
    status(msg || "Call ended.");
    ui.mute.textContent = "Mute";
    ui.btn.hidden = false;
    setTimeout(function () { if (!pc) ui.panel.hidden = true; }, 4000);
  }

  function boot() {
    fetch(API + "/config").then(function (r) { if (!r.ok) throw r.status; return r.json(); }).then(function (c) {
      cfg = c;
      document.body.appendChild(host);
      render();
    }).catch(function (code) { console.warn("[OTO Voice] widget unavailable (" + code + ")"); });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot); else boot();
})();
