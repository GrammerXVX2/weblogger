import sys, os
sys.stdout.reconfigure(encoding="utf-8", errors="replace")
os.chdir(r"C:\Users\Артём\.zcode\workspace\1797062911674-37cef488-4eb6-4258-b077-7b72558d9552\weblogger-work\weblogger")
os.environ["UPSTREAM_BASE_URL"] = "http://10.77.170.177:11434"

# Direct ASGI-level call but through the REAL app object, capturing any exception
# synchronously in this process (no uvicorn, no buffering issues).
import asyncio, json, traceback

import app as appmod

KEY = json.load(open(r"C:\Users\Артём\.zcode\workspace\1797062911674-37cef488-4eb6-4258-b077-7b72558d9552\e2e_key.json"))["api_key"]

async def main():
    scope = {
        "type": "http", "asgi": {"version": "3.0", "spec_version": "2.3"},
        "http_version": "1.1", "method": "POST", "scheme": "http",
        "path": "/v1/messages", "raw_path": b"/v1/messages",
        "query_string": b"", "root_path": "",
        "headers": [
            (b"host", b"test"),
            (b"content-type", b"application/json"),
            (b"x-api-key", KEY.encode()),
        ],
        "client": ("127.0.0.1", 11111), "server": ("127.0.0.1", 80),
    }
    body = json.dumps({"model":"glm-5.2","max_tokens":60,
        "messages":[{"role":"user","content":[{"type":"text","text":"скажи ок"}]}],"stream":False}).encode()
    messages = []
    async def receive():
        return {"type": "http.request", "body": body, "more_body": False}
    async def send(m):
        messages.append(m)

    # lifespan startup
    await appmod.app({"type": "lifespan", "state": {}}, receive, send) if False else None
    try:
        await appmod.app(scope, receive, send)
    except Exception:
        traceback.print_exc()
        return
    for m in messages:
        t = m.get("type")
        if t == "http.response.start":
            print("start:", m.get("status"))
        elif t == "http.response.body":
            print("body chunk:", len(m.get("body", b"")), bytes(m.get("body", b""))[:80])

asyncio.run(main())
