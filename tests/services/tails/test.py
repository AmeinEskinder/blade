"""A single cell makes overlapping requests share a VM and makes the observer's reports readable."""
import json
import sys
import time
import urllib.request


def get(path, timeout=8):
    with urllib.request.urlopen(f"http://localhost:{sys.argv[1]}/{path}", timeout=timeout) as response:
        return response.read().decode()


def reports():
    return json.loads(get("reports"))


def trace(name):
    until = time.monotonic() + 5
    while time.monotonic() < until:
        for item in reports()["traces"]:
            event = item["event"]
            if event.get("request", {}).get("url") == "https://producer.test/" + name or name in event:
                return item
        time.sleep(0.02)
    raise AssertionError(f"missing trace {name}")


assert get("spoof") == "sent"
assert get("ok") == "ok" and get("other") == "other"
for name in ["ok", "other", "error", "cpu", "memory", "cancel", "reject", "many"]:
    if name not in ("ok", "other"):
        assert get(name) == ("caught" if name in ("error", "cpu", "memory", "cancel") else name)
    item = trace(name)
    expected = {"error": "exception", "cpu": "exceededCpu", "memory": "exceededMemory",
                "cancel": "canceled", "reject": "exception"}.get(name, "ok")
    assert item["outcome"] == expected, item
    assert item["observer"] == "observer" and item["scriptName"] == "producer"
    assert 0 < item["cpuTime"] <= item["wallTime"] and item["eventTimestamp"] > 0, item
    assert item["event"]["request"]["headers"]["authorization"] == "REDACTED"
    assert item["logs"][0]["message"] == [name, {"n": 1}], item
    event, = item["diagnosticsChannelEvents"]
    assert event["channel"] == "test.orders" and event["message"] == {"name": name}, event
    if name in ("ok", "other"):
        assert [line["message"] for line in item["logs"][1:]] == [["done", name]], item
        if name == "ok": assert item["wallTime"] >= 100, item
    if name in ("error", "reject"):
        error, = item["exceptions"]
        assert error["message"] == ("background" if name == "reject" else "bad order"), error
    if name == "many": assert len(item["logs"]) <= 128 and item["truncated"]
    if name == "cpu": assert item["cpuTime"] > 0 and item["wallTime"] >= 900, item
    print("ok    tails:", name)

assert all(t["scriptName"] == "producer" for t in reports()["traces"])
assert get("rpc") == "hello world" and trace("rpcMethod")["event"] == {"rpcMethod": "hello"}
assert get("queue") == "queued" and trace("queue")["event"] == {"queue": "orders", "batchSize": 1}
assert get("scheduled") == "scheduled" and trace("cron")["event"] == {"cron": "* * * * *", "scheduledTime": 123000}
print("ok    tails: RPC, queue and scheduled")

# The observer cannot settle until the client releases it. Its waitUntil holds a slot, so an
# oversized burst must drop some traces and still answer every request.
for i in range(40):
    name = f"slow{i}"
    assert get(name, timeout=3) == name
assert 0 < reports()["sleeping"] <= 32, reports()["sleeping"]
assert get("release") == "released"
assert get("recovered") == "recovered" and trace("recovered")["outcome"] == "ok"
print("ok    tails: a slow tail cannot block the response or grow the backlog without bound")
