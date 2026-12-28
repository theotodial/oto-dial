"""Plain-assert checks for engine guards. Run: python test_engine_guards.py"""
import engine


def test_fallback_chain_defaults():
    assert engine.LLM_MODEL == "openai/gpt-oss-120b" or engine.os.getenv("OTOVOICE_ENGINE_LLM_MODEL")
    assert engine.FALLBACK_MODELS[0] == "openai/gpt-oss-20b" or engine.os.getenv("OTOVOICE_ENGINE_LLM_FALLBACKS")


def test_pick_llm_model():
    assert engine.pick_llm_model({})[0] == engine.LLM_MODEL
    p, f = engine.pick_llm_model({"llmModel": "openai/gpt-oss-20b"})
    assert p == "openai/gpt-oss-20b" and f[0] == "openai/gpt-oss-120b"
    assert engine.pick_llm_model({"llmModel": "evil/model"})[0] == engine.LLM_MODEL


def _llm(model="openai/gpt-oss-120b", state=None):
    return engine.FallbackGroqLLM(
        api_key="k1",
        api_keys=[("GROQ_API_KEY", "k1"), ("GROQ_API_KEY_2", "k2"), ("GROQ_API_KEY_3", "k3")],
        fallback_models=["openai/gpt-oss-20b", "qwen/qwen3.8-27b"],
        turn_state=state if state is not None else {},
        settings=engine.GroqLLMService.Settings(model=model),
    )


def test_token_budget_and_reasoning():
    llm = _llm()
    p = llm._shape({"model": "openai/gpt-oss-120b", "messages": [{"role": "system", "content": "x"}], "max_tokens": 999}, "openai/gpt-oss-120b")
    # gpt-oss: spoken 45 + reasoning headroom (Groq counts hidden reasoning in max_completion_tokens)
    assert p["max_completion_tokens"] == engine.SPOKEN_MAX_TOKENS + engine.REASONING_HEADROOM and "max_tokens" not in p
    assert p["reasoning_effort"] == "low" and p["extra_body"]["include_reasoning"] is False
    q = llm._shape({"model": "qwen/qwen3.8-27b", "messages": [{"role": "system", "content": "x"}], "extra_body": {"include_reasoning": False}}, "qwen/qwen3.8-27b")
    assert q["max_completion_tokens"] == engine.SPOKEN_MAX_TOKENS == 32 and q["reasoning_effort"] == "none"
    assert p["stop"] == ["\n\n"] and q["stop"] == ["\n\n"]
    # 32 spoken tokens is a code-level cap; the API ceiling leaves room for hidden reasoning (no empty replies).
    assert p["max_completion_tokens"] >= 200
    assert "include_reasoning" not in q["extra_body"]


def test_turn_notes_are_request_only():
    state = {"turn_notes": ["NOTE-A"]}
    llm = _llm(state=state)
    p = llm._shape({"model": "openai/gpt-oss-120b", "messages": [{"role": "user", "content": "hi"}]}, "openai/gpt-oss-120b")
    contents = [m["content"] for m in p["messages"]]
    assert contents[-2] == "NOTE-A" and contents[-1] == engine.TURN_REMINDER


def test_hedge_picks_other_model():
    llm = _llm()
    attempts = llm.plan()
    assert llm._hedge_for(attempts[0], attempts[1:])[0] == "openai/gpt-oss-20b"


def test_client_does_not_hide_retries():
    llm = _llm()
    assert llm._default_client.max_retries == 0


def test_voice_rules_short_and_honest():
    msgs = engine.build_messages({"systemPrompt": "You are Helena."}, "deepgram")
    sysmsg = msgs[0]["content"]
    assert "5 to 12 words" in sysmsg and "never stretch letters" in sysmsg
    assert "don't wanna guess" in sysmsg and "shouldn't have assumed" in sysmsg
    assert "[laughter]" in engine.build_messages({"systemPrompt": "x"}, "cartesia")[0]["content"]


def test_secret_mask():
    import os, secret_mask
    os.environ["OTOVOICE_TEST_API_KEY"] = "abcdefghijklmnop1234"
    try:
        out = secret_mask.mask("failed with key abcdefghijklmnop1234 and gsk_ABCDEFGH12345678 Token deadbeefdeadbeefdeadbeef")
        assert "abcdefghijklmnop1234" not in out and "gsk_ABCDEFGH" not in out and "deadbeefdeadbeef" not in out, out
        assert "[masked:OTOVOICE_TEST_API_KEY]" in out
    finally:
        os.environ.pop("OTOVOICE_TEST_API_KEY", None)


def test_phantom_tool_call_detected():
    assert engine._is_bogus_tool_call(Exception("Tool choice is none, but model called a tool"))
    assert not engine._is_bogus_tool_call(Exception("connection reset"))


def test_rate_limit_detected():
    assert engine._is_rate_limit(Exception("Error code: 429 - rate limit reached"))


def test_fact_guard_in_system_prompt():
    msgs = engine.build_messages({"systemPrompt": "You are Helena.", "messages": [{"role": "user", "content": "hi"}]})
    assert msgs[0]["role"] == "system" and "KNOWLEDGE RULE" in msgs[0]["content"]
    assert msgs[0]["content"].rstrip().endswith(engine.FACT_GUARD.rstrip())


def test_key_rotation_plan():
    llm = engine.FallbackGroqLLM(
        api_key="k1",
        api_keys=[("GROQ_API_KEY", "k1"), ("GROQ_API_KEY_2", "k2"), ("GROQ_API_KEY_3", "k3")],
        fallback_models=["openai/gpt-oss-120b", "qwen/qwen3.8-27b"],
        settings=engine.GroqLLMService.Settings(model="openai/gpt-oss-20b"),
        turn_state={},
    )
    engine.FallbackGroqLLM._blocked_until.clear()
    plan = llm.plan()
    assert [(m, n) for m, n, _ in plan[:4]] == [
        ("openai/gpt-oss-20b", "GROQ_API_KEY"), ("openai/gpt-oss-20b", "GROQ_API_KEY_2"),
        ("openai/gpt-oss-20b", "GROQ_API_KEY_3"), ("openai/gpt-oss-120b", "GROQ_API_KEY"),
    ]
    import time as _t
    engine.FallbackGroqLLM._blocked_until[("GROQ_API_KEY", "openai/gpt-oss-20b")] = _t.time() + 60
    assert llm.plan()[0][:2] == ("openai/gpt-oss-20b", "GROQ_API_KEY_2")
    for n in ("GROQ_API_KEY_2", "GROQ_API_KEY_3"):
        engine.FallbackGroqLLM._blocked_until[(n, "openai/gpt-oss-20b")] = _t.time() + 60
    assert llm.plan()[0][:2] == ("openai/gpt-oss-120b", "GROQ_API_KEY")
    c2 = llm._client_for("GROQ_API_KEY_2", "k2")
    assert c2 is not llm._default_client and c2.api_key == "k2"
    assert str(c2.base_url) == str(llm._default_client.base_url) and "groq.com" in str(c2.base_url)
    engine.FallbackGroqLLM._blocked_until.clear()


def test_key_pool_env(monkey=None):
    import os
    saved = {n: os.environ.get(n) for n in engine.GROQ_KEY_NAMES}
    try:
        os.environ["GROQ_API_KEY"], os.environ["GROQ_API_KEY_2"], os.environ["GROQ_API_KEY_3"] = "a", "b", "a"
        assert [n for n, _ in engine.groq_key_pool()] == ["GROQ_API_KEY", "GROQ_API_KEY_2"]
    finally:
        for n, v in saved.items():
            if v is None:
                os.environ.pop(n, None)
            else:
                os.environ[n] = v

if __name__ == "__main__":
    n = 0
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn(); n += 1
    print(f"ok {n} engine guard tests")


def test_pacing_lead_lets_audio_run_ahead_then_paces():
    import asyncio as _a
    from types import SimpleNamespace

    out = SimpleNamespace(_params=SimpleNamespace(audio_out_skip_pacing=False), _next_send_time=0.0, _send_interval=0.04,
                          _write_audio_sleep=None)
    engine.install_pacing_lead(out, 0.6)
    slept = []
    real_sleep = _a.sleep

    async def fake_sleep(s):
        slept.append(s)

    async def run():
        engine.asyncio.sleep = fake_sleep
        try:
            for _ in range(15):  # first 600 ms of audio go out without waiting
                await out._write_audio_sleep()
            assert not slept
            await out._write_audio_sleep()
            await out._write_audio_sleep()
            assert slept and slept[-1] > 0
        finally:
            engine.asyncio.sleep = real_sleep

    _a.run(run())


def test_reply_check_logged_every_turn():
    import os
    src = open(os.path.join(os.path.dirname(__file__), "engine.py")).read()
    assert "[LLM ReplyCheck] chars={len(spoken)} words={words}" in src
    assert "await self._reply_check()" in src and "_reply_check(interrupted=True)" in src
    assert '"outRate": OUT_RATE' in src
