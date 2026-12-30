"""Exercise the pull API against the running app, including late and repeated answers."""
import base64
import json
import sys
import time
import urllib.error
import urllib.request

base = f"http://127.0.0.1:{sys.argv[1]}/queues"


def post(path, body, status=200, token="test-token"):
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    request = urllib.request.Request(f"{base}/{path}", json.dumps(body).encode(), headers)
    try:
        response = urllib.request.urlopen(request, timeout=5)
    except urllib.error.HTTPError as error:
        response = error
    with response:
        data = response.read()
        assert response.status == status, (path, response.status, data[:500])
        if status == 200:
            return json.loads(data)


def pull(queue="pull", **settings):
    return post(queue + "/messages/pull", settings)["messages"]


def lease(message, **options):
    return {"lease_id": message["lease_id"], **options}


def ack(acks=(), retries=(), status=200):
    post("pull/messages/ack", {"acks": acks, "retries": retries}, status)


post("pull/messages/pull", {}, 401, token=None)
post("pull/messages/ack", {}, 401, token="wrong")
post("jobs/messages/pull", {}, 404)
post("pull/messages/pull", {"batch_size": 101}, 400)
post("pull/messages/pull", {"visibility_timeout_ms": 0}, 400)
print("ok    pull and ack require the queue token and a pull consumer")

result = post("pull/messages/pull", {"batch_size": 2, "visibility_timeout_ms": 5000})
one, two = result["messages"]
assert result["message_backlog_count"] == 4
three, four = pull()
messages = [one, two, three, four]
assert len({m["lease_id"] for m in messages}) == len({m["id"] for m in messages}) == 4
assert all(m["attempts"] == 1 and m["timestamp_ms"] > 0 for m in messages)
assert [m["metadata"]["CF-Content-Type"] for m in messages] == ["json", "text", "bytes", "v8"]
assert one["body"] == {"job": 1} and two["body"] == "two"
assert base64.b64decode(three["body"]) == bytes([0, 255]) and base64.b64decode(four["body"])
assert not pull()
print("ok    existing messages keep all four encodings and get distinct leases")

ack([lease(three)], [lease(two, delay_seconds=-1)], 400)
ack([lease(one)], [lease(two, delay_seconds=1), lease(four)])
again, = pull(visibility_timeout_ms=5000)
assert again["id"] == four["id"] and again["attempts"] == 2
ack([lease(four)], [lease(again)])
assert not pull()
time.sleep(1.1)
ack([lease(three)])
reappeared = pull(visibility_timeout_ms=300)
assert {m["id"] for m in reappeared} == {two["id"], three["id"]}
assert all(m["attempts"] == 2 and m["lease_id"] not in (two["lease_id"], three["lease_id"]) for m in reappeared)
ack([lease(next(m for m in reappeared if m["id"] == two["id"]))], [lease(three)])
assert not pull()
print("ok    an expired lease cannot decide a new delivery and retries honor their delay")

dead = []
for _ in range(60):
    dead.extend(pull("expired", visibility_timeout_ms=10000))
    if len(dead) >= 2:
        break
    time.sleep(0.05)
assert len(dead) == 2 and all(m["attempts"] == 1 for m in dead), dead
assert {m["metadata"]["CF-Content-Type"]: m["body"] for m in dead} == {"bytes": three["body"], "v8": four["body"]}
post("expired/messages/ack", {"acks": [lease(m) for m in dead]})
assert not pull("expired") and not pull()
print("ok    retries and timeouts move exhausted messages to the dead letter queue")
