"""Keypad (DTMF) collector: phone DTMF + Test Lab keypad -> one masked transcript entry + one LLM message."""
import asyncio

from pipecat.audio.dtmf.types import KeypadEntry
from pipecat.frames.frames import InputDTMFFrame, LLMMessagesAppendFrame, TextFrame
from pipecat.processors.frameworks.rtvi.frames import RTVIClientMessageFrame

import engine


def make():
    sent, pushed = [], []

    async def send(msg):
        sent.append(msg)

    k = engine.KeypadCollector(send, idle_s=0.05)

    async def push(frame, direction=None):
        pushed.append(frame)

    k.push_frame = push
    return k, sent, pushed


def test_digit_sources():
    assert engine.KeypadCollector.digit_of(InputDTMFFrame(button=KeypadEntry.FIVE)) == "5"
    assert engine.KeypadCollector.digit_of(InputDTMFFrame(button=KeypadEntry.POUND)) == "#"
    assert engine.KeypadCollector.digit_of(RTVIClientMessageFrame(msg_id="1", type="dtmf", data={"digit": "7"})) == "7"
    assert engine.KeypadCollector.digit_of(RTVIClientMessageFrame(msg_id="1", type="dtmf", data={"digit": "77"})) == ""
    assert engine.KeypadCollector.digit_of(RTVIClientMessageFrame(msg_id="1", type="other", data={})) is None
    assert engine.KeypadCollector.digit_of(TextFrame(text="hi")) is None


def test_pound_flushes_masked_entry_and_llm_message():
    async def run():
        k, sent, pushed = make()
        for d in "1234#":
            await k.key(d)
        assert sent[0]["text"] == "[Keypad: \u2022\u2022\u2022\u2022]"
        assert sent[0]["role"] == "user" and sent[0]["keypad"] is True
        assert "1234" not in str(sent)
        assert isinstance(pushed[0], LLMMessagesAppendFrame) and pushed[0].run_llm is True
        assert "1234" in pushed[0].messages[0]["content"]
    asyncio.run(run())


def test_star_clears_and_idle_flushes():
    async def run():
        k, sent, pushed = make()
        await k.key("9")
        await k.key("*")
        await k.key("4")
        await k.key("2")
        await asyncio.sleep(0.12)
        assert len(pushed) == 1 and "keypad: 42." in pushed[0].messages[0]["content"]
        assert sent[0]["text"] == "[Keypad: \u2022\u2022]"
        await k.key("#")  # empty entry: nothing sent
        assert len(pushed) == 1
    asyncio.run(run())


def test_protected_greeting_strategy():
    from pipecat.turns.user_mute.mute_until_first_bot_complete_user_mute_strategy import MuteUntilFirstBotCompleteUserMuteStrategy
    assert engine.protected_greeting_strategies({}) == []
    s = engine.protected_greeting_strategies({"protectGreeting": True})
    assert len(s) == 1 and isinstance(s[0], MuteUntilFirstBotCompleteUserMuteStrategy)


def test_greeting_logged_once():
    log = {"transcript": [{"role": "assistant", "text": "Hi, this is Sofia.", "closed": True, "voicing": True}], "timings": []}
    engine.log_call_event(log, {"type": "agent_text", "text": "Hi, this is"})
    engine.log_call_event(log, {"type": "agent_text", "text": "Sofia."})
    engine.log_call_event(log, {"type": "bot_stopped"})
    engine.log_call_event(log, {"type": "transcript", "text": "What are your hours?"})
    engine.log_call_event(log, {"type": "agent_text", "text": "We open"})
    engine.log_call_event(log, {"type": "agent_text", "text": "at nine."})
    engine.log_call_event(log, {"type": "bot_stopped"})
    assert [(t["role"], t["text"]) for t in log["transcript"]] == [
        ("assistant", "Hi, this is Sofia."), ("user", "What are your hours?"), ("assistant", "We open at nine.")]
    assert "voicing" not in log["transcript"][0]
