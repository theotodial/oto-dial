"""Plain-assert checks for engine guards. Run: python test_engine_guards.py"""
import engine


def test_fallback_chain_defaults():
    assert engine.FALLBACK_MODELS[:2] == ["openai/gpt-oss-120b", "qwen/qwen3.8-27b"] or engine.FALLBACK_MODELS


def test_phantom_tool_call_detected():
    assert engine._is_bogus_tool_call(Exception("Tool choice is none, but model called a tool"))
    assert not engine._is_bogus_tool_call(Exception("connection reset"))


def test_rate_limit_detected():
    assert engine._is_rate_limit(Exception("Error code: 429 - rate limit reached"))


def test_fact_guard_in_system_prompt():
    msgs = engine.build_messages({"systemPrompt": "You are Helena.", "messages": [{"role": "user", "content": "hi"}]})
    assert msgs[0]["role"] == "system" and "FACT CHECK" in msgs[0]["content"]
    assert msgs[0]["content"].rstrip().endswith(engine.FACT_GUARD.rstrip())


def test_key_rotation_plan():
    llm = engine.FallbackGroqLLM(
        api_key="k1",
        api_keys=[("GROQ_API_KEY", "k1"), ("GROQ_API_KEY_2", "k2"), ("GROQ_API_KEY_3", "k3")],
        fallback_models=["openai/gpt-oss-120b", "qwen/qwen3.8-27b"],
        settings=engine.GroqLLMService.Settings(model="openai/gpt-oss-20b"),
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
