import sys, os
sys.stdout.reconfigure(encoding="utf-8", errors="replace")
os.chdir(r"C:\Users\Артём\.zcode\workspace\1797062911674-37cef488-4eb6-4258-b077-7b72558d9552\weblogger-work\weblogger")
os.environ["UPSTREAM_BASE_URL"] = "http://10.77.170.177:11434"

from starlette.middleware.base import BaseHTTPMiddleware
from starlette.responses import PlainTextResponse
import traceback

import app as appmod

class CatchAll(BaseHTTPMiddleware):
    async def dispatch(self, request, call_next):
        try:
            return await call_next(request)
        except Exception:
            traceback.print_exc(file=sys.stderr)
            sys.stderr.flush()
            return PlainTextResponse("middleware-caught", status_code=500)

appmod.app.add_middleware(CatchAll)

import uvicorn
uvicorn.run(appmod.app, host="127.0.0.1", port=9183, log_level="warning")
