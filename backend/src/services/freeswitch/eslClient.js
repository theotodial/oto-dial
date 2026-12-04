/**
 * Minimal FreeSWITCH Event Socket (inbound mode) client. No external dependency.
 * - auth, `event json ...` subscription, `api` commands (serialized; replies arrive in order)
 * - auto-reconnect with backoff; emits "connected", "disconnected", "event"
 */
import net from "net";
import { EventEmitter } from "events";

export class EslClient extends EventEmitter {
  constructor({ host = "127.0.0.1", port = 8021, password, events = [], log = console } = {}) {
    super();
    this.host = host;
    this.port = port;
    this.password = password;
    this.events = events;
    this.log = log;
    this.sock = null;
    this.buf = Buffer.alloc(0);
    this.pending = []; // FIFO of { resolve, reject, timer } for command/api replies
    this.connected = false;
    this.stopped = false;
    this.backoffMs = 1000;
  }

  start() {
    this.stopped = false;
    this._connect();
    return this;
  }

  stop() {
    this.stopped = true;
    try {
      this.sock?.destroy();
    } catch {}
  }

  _connect() {
    if (this.stopped) return;
    const sock = net.createConnection({ host: this.host, port: this.port });
    this.sock = sock;
    this.buf = Buffer.alloc(0);
    sock.setKeepAlive(true, 15000);
    sock.on("data", (d) => this._onData(d));
    sock.on("error", (e) => this.log.warn?.("[FS ESL] socket error", e?.message || e));
    sock.on("close", () => {
      const was = this.connected;
      this.connected = false;
      for (const p of this.pending.splice(0)) {
        clearTimeout(p.timer);
        p.reject(new Error("esl_disconnected"));
      }
      if (was) this.emit("disconnected");
      if (!this.stopped) {
        const wait = this.backoffMs;
        this.backoffMs = Math.min(30000, this.backoffMs * 2);
        setTimeout(() => this._connect(), wait).unref?.();
      }
    });
  }

  _onData(chunk) {
    this.buf = Buffer.concat([this.buf, chunk]);
    for (;;) {
      const sep = this.buf.indexOf("\n\n");
      if (sep < 0) return;
      const headText = this.buf.slice(0, sep).toString("utf8");
      const headers = parseHeaders(headText);
      const len = Number(headers["Content-Length"] || 0);
      if (this.buf.length < sep + 2 + len) return;
      const body = this.buf.slice(sep + 2, sep + 2 + len).toString("utf8");
      this.buf = this.buf.slice(sep + 2 + len);
      this._onFrame(headers, body);
    }
  }

  _onFrame(h, body) {
    const ct = h["Content-Type"];
    if (ct === "auth/request") {
      this._write(`auth ${this.password}\n\n`);
      this.pending.unshift({
        resolve: async (r) => {
          if (!String(r.headers["Reply-Text"] || "").startsWith("+OK")) {
            this.log.error?.("[FS ESL] auth failed", r.headers["Reply-Text"]);
            return;
          }
          this.connected = true;
          this.backoffMs = 1000;
          if (this.events.length) {
            try {
              await this.command(`event json ${this.events.join(" ")}`);
            } catch (e) {
              this.log.warn?.("[FS ESL] event subscribe failed", e?.message);
            }
          }
          this.emit("connected");
        },
        reject: () => {},
        timer: null,
      });
      return;
    }
    if (ct === "command/reply" || ct === "api/response") {
      const p = this.pending.shift();
      if (p) {
        clearTimeout(p.timer);
        p.resolve({ headers: h, body });
      }
      return;
    }
    if (ct === "text/event-json") {
      try {
        const ev = JSON.parse(body);
        this.emit("event", ev);
      } catch (e) {
        this.log.warn?.("[FS ESL] bad event json", e?.message);
      }
      return;
    }
    if (ct === "text/disconnect-notice") {
      try {
        this.sock?.destroy();
      } catch {}
    }
  }

  _write(s) {
    this.sock?.write(s);
  }

  _send(raw, timeoutMs = 10000) {
    return new Promise((resolve, reject) => {
      if (!this.sock || this.sock.destroyed) return reject(new Error("esl_not_connected"));
      const entry = { resolve, reject, timer: null };
      entry.timer = setTimeout(() => {
        const i = this.pending.indexOf(entry);
        if (i >= 0) this.pending.splice(i, 1);
        reject(new Error("esl_timeout"));
        // Reply ordering is now unknown: reset the connection.
        try {
          this.sock?.destroy();
        } catch {}
      }, timeoutMs);
      this.pending.push(entry);
      this._write(raw);
    });
  }

  command(cmd, timeoutMs) {
    return this._send(`${cmd}\n\n`, timeoutMs);
  }

  /** Run an API command; resolves with the trimmed body text. */
  async api(cmd, timeoutMs) {
    if (!this.connected) throw new Error("esl_not_connected");
    const r = await this._send(`api ${cmd}\n\n`, timeoutMs);
    return String(r.body || "").trim();
  }
}

function parseHeaders(text) {
  const out = {};
  for (const line of text.split("\n")) {
    const i = line.indexOf(":");
    if (i <= 0) continue;
    const k = line.slice(0, i).trim();
    let v = line.slice(i + 1).trim();
    try {
      v = decodeURIComponent(v);
    } catch {}
    out[k] = v;
  }
  return out;
}
