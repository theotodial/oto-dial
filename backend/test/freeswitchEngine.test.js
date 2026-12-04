import test from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { EslClient } from "../src/services/freeswitch/eslClient.js";
import {
  telephonyEngineForUser,
  mintSipCredential,
  sipPasswordFor,
  credentialWindow,
  normalizeNanpE164,
  safeTokenEqual,
} from "../src/services/freeswitch/fsSettings.js";

const U = "695fb4573925f8cf08a60ff2";
const OTHER = "6a0000000000000000000001";

test("engine flag: master off => telnyx; pilot list; default; rollback wins", () => {
  assert.equal(telephonyEngineForUser(U, {}), "telnyx");
  const base = { FREESWITCH_ENABLED: "true" };
  assert.equal(telephonyEngineForUser(U, base), "telnyx");
  assert.equal(telephonyEngineForUser(U, { ...base, FREESWITCH_USER_IDS: U }), "freeswitch");
  assert.equal(telephonyEngineForUser(OTHER, { ...base, FREESWITCH_USER_IDS: U }), "telnyx");
  assert.equal(telephonyEngineForUser(OTHER, { ...base, FREESWITCH_DEFAULT_ENGINE: "freeswitch" }), "freeswitch");
  assert.equal(
    telephonyEngineForUser(U, { ...base, FREESWITCH_DEFAULT_ENGINE: "freeswitch", FREESWITCH_TELNYX_ROLLBACK_USER_IDS: U }),
    "telnyx"
  );
});

test("SIP credential is per-user, per-window and needs a real secret", () => {
  const env = { FREESWITCH_SIP_SECRET: "x".repeat(40), FREESWITCH_CRED_TTL_HOURS: "12" };
  const w = credentialWindow(Date.UTC(2026, 11, 4, 10), env);
  const a = sipPasswordFor(U, w.index, env);
  assert.equal(a.length, 32);
  assert.notEqual(a, sipPasswordFor(OTHER, w.index, env));
  assert.notEqual(a, sipPasswordFor(U, w.index + 1, env));
  const c = mintSipCredential(U, { nowMs: Date.UTC(2026, 11, 4, 10), env });
  assert.equal(c.username, U);
  assert.equal(c.password, a);
  assert.equal(new Date(c.expiresAt).getTime(), w.expiresAt);
  assert.throws(() => sipPasswordFor(U, 1, { FREESWITCH_SIP_SECRET: "short" }));
});

test("NANP normalization: +1 US/CA only", () => {
  assert.equal(normalizeNanpE164("+18334932923"), "+18334932923");
  assert.equal(normalizeNanpE164("(206) 864-6336"), "+12068646336");
  assert.equal(normalizeNanpE164("+442071234567"), null);
  assert.equal(normalizeNanpE164("011441234567890"), null);
  assert.equal(normalizeNanpE164("+11234567890"), null);
  assert.equal(safeTokenEqual("abc", "abc"), true);
  assert.equal(safeTokenEqual("abc", "abd"), false);
  assert.equal(safeTokenEqual("", ""), false);
});

test("ESL client: auth, event subscription, api replies in order, events parsed", async () => {
  const seen = [];
  const server = net.createServer((sock) => {
    sock.write("Content-Type: auth/request\n\n");
    let buf = "";
    sock.on("data", (d) => {
      buf += d.toString();
      let i;
      while ((i = buf.indexOf("\n\n")) >= 0) {
        const cmd = buf.slice(0, i);
        buf = buf.slice(i + 2);
        seen.push(cmd);
        if (cmd.startsWith("auth ")) {
          sock.write(`Content-Type: command/reply\nReply-Text: ${cmd === "auth pw" ? "+OK accepted" : "-ERR invalid"}\n\n`);
        } else if (cmd.startsWith("event json")) {
          sock.write("Content-Type: command/reply\nReply-Text: +OK event listener enabled json\n\n");
          const ev = JSON.stringify({ "Event-Name": "CHANNEL_ANSWER", "Unique-ID": "u1", variable_otodial_leg: "pstn_in" });
          sock.write(`Content-Length: ${Buffer.byteLength(ev)}\nContent-Type: text/event-json\n\n${ev}`);
        } else if (cmd.startsWith("api ")) {
          const body = `+OK ${cmd.slice(4)}`;
          // split the frame across two writes to exercise buffering
          const frame = `Content-Type: api/response\nContent-Length: ${Buffer.byteLength(body)}\n\n${body}`;
          sock.write(frame.slice(0, 10));
          sock.write(frame.slice(10));
        }
      }
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  const client = new EslClient({ port, password: "pw", events: ["CHANNEL_ANSWER"], log: { warn() {}, error() {} } });
  const events = [];
  client.on("event", (e) => events.push(e));
  const connected = new Promise((r) => client.once("connected", r));
  client.start();
  await connected;
  const [a, b] = await Promise.all([client.api("status"), client.api("db select/otodial_did/+18334932923")]);
  assert.equal(a, "+OK status");
  assert.equal(b, "+OK db select/otodial_did/+18334932923");
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(events.length, 1);
  assert.equal(events[0]["Unique-ID"], "u1");
  assert.ok(seen.includes("event json CHANNEL_ANSWER"));
  client.stop();
  server.close();
});
