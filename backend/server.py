import os

import httpx
from dotenv import load_dotenv
from fastapi import FastAPI, Request, Response

load_dotenv()

TARGET = os.environ.get("EXPRESS_TARGET")

app = FastAPI()
client = httpx.AsyncClient(base_url=TARGET, timeout=90.0)


@app.api_route("/{path:path}", methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"])
async def proxy(path: str, request: Request):
    """Forwards /api requests from the ingress (port 8001) to the Express app on port 3000."""
    url = f"/{path}"
    if request.url.query:
        url += f"?{request.url.query}"
    headers = {k: v for k, v in request.headers.items() if k.lower() != "host"}
    body = await request.body()
    resp = await client.request(request.method, url, headers=headers, content=body)
    skip = {"content-encoding", "transfer-encoding", "content-length", "connection"}
    out_headers = {k: v for k, v in resp.headers.items() if k.lower() not in skip}
    return Response(content=resp.content, status_code=resp.status_code, headers=out_headers)
