import logging
import os

import psycopg
from fastapi import Depends, FastAPI, Header, HTTPException
from fastapi.responses import JSONResponse
from psycopg.rows import dict_row
from pydantic import BaseModel, Field

from . import domain, runtime
from .platform import PlatformError, authenticated

log = logging.getLogger(__name__)
app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)


class BridgeRequest(BaseModel):
    actor: dict
    method: str
    path: str
    query: dict = Field(default_factory=dict)
    body: dict = Field(default_factory=dict)


def authenticate(authorization: str | None = Header(None)):
    if not authenticated(authorization):
        raise HTTPException(403, "Service authentication required")


@app.get("/healthz")
def health():
    return {"status": "ok"}


@app.post("/v1/request", dependencies=[Depends(authenticate)])
def request(envelope: BridgeRequest):
    try:
        with psycopg.connect(os.environ["DATABASE_URL"], row_factory=dict_row) as conn:
            args = (
                conn,
                envelope.actor,
                envelope.method,
                envelope.path,
                envelope.body,
                envelope.query,
            )
            result = runtime.handle(*args)
            if result is None:
                result = domain.handle(*args)
            status, body = result
        return JSONResponse(body, status_code=status)
    except (domain.DomainError, PlatformError) as exc:
        return JSONResponse(exc.body, status_code=exc.status)
    except runtime.RunError as exc:
        return JSONResponse({"error": str(exc), **exc.extra}, status_code=exc.status)
    except Exception:
        log.exception("Grants request failed")
        return JSONResponse({"error": "Grants request failed"}, status_code=500)
