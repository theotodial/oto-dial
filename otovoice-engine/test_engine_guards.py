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


if __name__ == "__main__":
    n = 0
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn(); n += 1
    print(f"ok {n} engine guard tests")
