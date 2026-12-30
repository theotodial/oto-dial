import asyncio
import json
import unittest

from fastapi import FastAPI
from fastapi.testclient import TestClient

import phone


class _WS:
    def __init__(self, msgs):
        self.msgs = list(msgs)

    async def receive_text(self):
        if not self.msgs:
            await asyncio.sleep(5)
        return self.msgs.pop(0)


class PhoneTransportTests(unittest.TestCase):
    def setUp(self):
        self.app = FastAPI()
        self.ran = []

        async def fake_run(connection, cfg, meta, transport=None):
            self.ran.append((connection, cfg, meta, transport))

        phone.register(self.app, fake_run, lambda: False, lambda: True)
        self.client = TestClient(self.app)

    def test_token_shape(self):
        self.assertTrue(phone.valid_token("a" * 64))
        self.assertFalse(phone.valid_token("../../etc"))
        self.assertFalse(phone.valid_token("A" * 64))
        self.assertFalse(phone.valid_token("a" * 8))

    def test_prepare_is_loopback_only(self):
        r = self.client.post("/api/phone/prepare", json={"token": "a" * 64, "config": {"type": "config"}})
        self.assertEqual(r.status_code, 404)

    def test_stream_from_non_loopback_is_refused(self):
        with self.assertRaises(Exception):
            with self.client.websocket_connect("/ws/phone/" + "a" * 64) as ws:
                ws.receive_text()
        self.assertEqual(self.ran, [])

    def test_wait_for_start_skips_connected(self):
        ws = _WS([json.dumps({"event": "connected"}), "not json", json.dumps({"event": "start", "stream_id": "s1", "start": {"call_control_id": "v3:x", "media_format": {"encoding": "PCMU"}}})])
        start = asyncio.run(phone.wait_for_start(ws, timeout=2))
        self.assertEqual(start["stream_id"], "s1")

    def test_wait_for_start_times_out(self):
        self.assertIsNone(asyncio.run(phone.wait_for_start(_WS([]), timeout=0.2)))

    def test_pending_tokens_expire(self):
        phone.PENDING["b" * 64] = {"cfg": {}, "meta": {}, "exp": 0}
        phone._prune()
        self.assertNotIn("b" * 64, phone.PENDING)

    def test_call_tools(self):
        tools, fns = phone.build_call_tools({"endCall": True, "transfer": False}, {"actionUrl": "http://127.0.0.1:5000/x", "sessionId": "s", "callbackToken": "t"})
        self.assertEqual(sorted(fns), ["end_call"])
        self.assertEqual([t.name for t in tools.standard_tools], ["end_call"])
        tools, fns = phone.build_call_tools({"endCall": True, "transfer": True}, {"actionUrl": "http://127.0.0.1:5000/x"})
        self.assertEqual(sorted(fns), ["end_call", "transfer_call"])
        self.assertEqual(phone.build_call_tools({"endCall": True}, {"actionUrl": None}), (None, {}))

    def test_transfer_tool_takes_a_summary_for_warm_transfer(self):
        tools, _ = phone.build_call_tools({"endCall": True, "transfer": True}, {"actionUrl": "http://127.0.0.1:5000/x"})
        t = [x for x in tools.standard_tools if x.name == "transfer_call"][0]
        self.assertIn("summary", t.properties)
        self.assertIn("reason", t.properties)

    def test_custom_business_tools_are_exposed_without_urls(self):
        spec = {"name": "check_order", "description": "Look up an order by number", "properties": {"order_id": {"type": "string", "description": "Order number"}}, "required": ["order_id", "ghost"], "timeoutMs": 4000}
        tools, fns = phone.build_call_tools({"endCall": True, "custom": [spec, {"name": "end_call"}]}, {"actionUrl": "http://127.0.0.1:5000/x"})
        self.assertEqual(sorted(fns), ["check_order", "end_call"])
        t = [x for x in tools.standard_tools if x.name == "check_order"][0]
        self.assertEqual(t.required, ["order_id"])
        self.assertNotIn("url", json.dumps(t.properties))

    def test_ivr_routing_and_keypad_tools(self):
        tools, fns = phone.build_call_tools({"endCall": True, "transfer": True, "dtmf": True, "destinations": [{"name": "Billing", "description": "invoices"}, {"name": "Dispatch"}]}, {"actionUrl": "http://127.0.0.1:5000/x"})
        self.assertIn("press_digits", fns)
        t = [x for x in tools.standard_tools if x.name == "transfer_call"][0]
        self.assertEqual(t.properties["destination"]["enum"], ["Billing", "Dispatch"])
        self.assertEqual(t.required, ["destination"])

    def test_handoff_tool_names_only_and_applies_config(self):
        calls = []

        class _Params:
            arguments = {"agent": "Billing", "summary": "Wants a refund on invoice 22"}
            llm = None

            async def result_callback(self, out):
                calls.append(("result", out))

        meta = {"actionUrl": "http://127.0.0.1:5000/x", "sessionId": "s", "callbackToken": "t"}
        tools, fns = phone.build_call_tools({"handoff": [{"name": "Billing", "description": "refunds and invoices"}, {"name": "Sales"}]}, meta)
        t = [x for x in tools.standard_tools if x.name == "handoff_to_agent"][0]
        self.assertEqual(t.properties["agent"]["enum"], ["Billing", "Sales"])
        self.assertEqual(t.required, ["agent"])
        self.assertNotIn("agentId", json.dumps(t.properties))

        async def fake_act_post(*_a, **_k):
            raise AssertionError("no network in tests")

        async def apply(cfg, params, name):
            calls.append(("apply", cfg["systemPrompt"], name))

        meta["apply_handoff"] = apply
        orig = phone.httpx.AsyncClient

        class _Resp:
            status_code = 200

            def json(self):
                return {"ok": True, "agentName": "Sam", "config": {"systemPrompt": "You are Sam"}}

        class _Client:
            def __init__(self, *a, **k):
                pass

            async def __aenter__(self):
                return self

            async def __aexit__(self, *a):
                return False

            async def post(self, url, json=None):
                calls.append(("post", json["action"], json["agent"]))
                return _Resp()

        phone.httpx.AsyncClient = _Client
        try:
            asyncio.run(fns["handoff_to_agent"](_Params()))
        finally:
            phone.httpx.AsyncClient = orig
        self.assertEqual(calls[0], ("post", "handoff", "Billing"))
        self.assertEqual(calls[1], ("apply", "You are Sam", "Sam"))
        self.assertTrue(calls[2][1]["ok"])

    def test_serializer_available(self):
        self.assertIsNotNone(phone.TelnyxFrameSerializer, phone.PHONE_IMPORT_ERROR)



class FsStreamSerializerTests(unittest.TestCase):
    def setUp(self):
        self.ser = phone.FsStreamSerializer()
        self.ser._sample_rate = 8000

    def test_binary_is_caller_audio(self):
        frames = asyncio.run(self.ser.deserialize(b"\x01\x00" * 160))
        self.assertEqual(len(frames), 1)
        self.assertEqual(type(frames[0]).__name__, "InputAudioRawFrame")
        self.assertEqual(frames[0].sample_rate, 8000)
        self.assertEqual(len(frames[0].audio), 320)

    def test_dtmf_text(self):
        frames = asyncio.run(self.ser.deserialize(json.dumps({"event": "dtmf", "digit": "5"})))
        self.assertEqual(type(frames[0]).__name__, "InputDTMFFrame")
        self.assertEqual(asyncio.run(self.ser.deserialize(json.dumps({"event": "dtmf", "digit": "x"}))), [])
        self.assertEqual(asyncio.run(self.ser.deserialize("junk")), [])

    def test_output_audio_and_clear(self):
        from pipecat.frames.frames import InterruptionFrame, OutputAudioRawFrame
        out = asyncio.run(self.ser.serialize(OutputAudioRawFrame(audio=b"\x02\x00" * 160, sample_rate=8000, num_channels=1)))
        msg = json.loads(out[0])
        self.assertEqual(msg["type"], "ovAudio")
        import base64
        self.assertEqual(len(base64.b64decode(msg["data"])), 320)
        up = asyncio.run(self.ser.serialize(OutputAudioRawFrame(audio=b"\x02\x00" * 480, sample_rate=24000, num_channels=1)))
        self.assertTrue(json.loads(up[0])["type"] == "ovAudio" or up == [])
        self.assertEqual(json.loads(asyncio.run(self.ser.serialize(InterruptionFrame()))[0]), {"type": "ovClear"})


class FsStreamRouteTests(unittest.TestCase):
    def test_fs_stream_from_non_loopback_is_refused(self):
        app = FastAPI()
        ran = []

        async def fake_run(connection, cfg, meta, transport=None):
            ran.append(1)

        phone.register(app, fake_run, lambda: False, lambda: True)
        with self.assertRaises(Exception):
            with TestClient(app).websocket_connect("/ws/fsphone/" + "a" * 64) as ws:
                ws.receive_text()
        self.assertEqual(ran, [])

if __name__ == "__main__":
    unittest.main()
