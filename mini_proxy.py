import sys, os
sys.stdout.reconfigure(encoding="utf-8", errors="replace")
os.chdir(r"C:\Users\Артём\.zcode\workspace\1797062911674-37cef488-4eb6-4258-b077-7b72558d9552\weblogger-work\weblogger")
os.environ["UPSTREAM_BASE_URL"] = "http://10.77.170.177:11434"
import json
import httpx, uvicorn
from fastapi import FastAPI, Request
from starlette.responses import StreamingResponse

mini = FastAPI()
KEY = json.load(open(r"C:\Users\Артём\.zcode\workspace\1797062911674-37cef488-4eb6-4258-b077-7b72558d9552\e2e_key.json"))["api_key"]

@mini.post("/v1/messages")
async def p(request: Request):
    rb = await request.body()
    cl = httpx.AsyncClient(timeout=120)
    req = cl.build_request("POST", "http://10.77.170.177:11434/v1/messages", content=rb,
        headers={"content-type": request.headers.get("content-type", "application/json"), "x-api-key": KEY})
    up = await cl.send(req, stream=True)
    async def gen():
        try:
            async for chunk in up.aiter_raw():
                yield chunk
        finally:
            await up.aclose()
            await cl.aclose()
    return StreamingResponse(gen(), status_code=up.status_code,
        headers={"content-type": up.headers.get("content-type", "application/json")})

uvicorn.run(mini, host="127.0.0.1", port=9184, log_level="debug")
