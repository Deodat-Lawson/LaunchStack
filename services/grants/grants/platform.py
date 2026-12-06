"""Private transport to existing LaunchStack services. Actor identity is server supplied."""

import hmac
import json
import os
from functools import cache
from urllib.error import HTTPError, URLError
from urllib.request import HTTPRedirectHandler, Request, build_opener

import psycopg


class PlatformError(Exception):
    def __init__(self, status, body):
        super().__init__(body.get("error", "Platform request failed"))
        self.status = status
        self.body = body


@cache
def credential():
    override = os.environ.get("GRANTS_SERVICE_TOKEN")
    if override:
        return override
    with psycopg.connect(os.environ["DATABASE_URL"]) as conn:
        return conn.execute(
            "SELECT token FROM pdr_ai_v2_grants_service_credential WHERE id"
        ).fetchone()[0]


def authenticated(value):
    return hmac.compare_digest(
        (value or "").encode(), ("Bearer " + credential()).encode()
    )


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def call(actor, operation, payload):
    # Check before sending any billable request. The receiving platform also
    # locks the lease when admitting the effect, closing the inter-process race.
    if operation in {"structured", "retrieve", "searchGrants", "fetchPage"}:
        with psycopg.connect(os.environ["DATABASE_URL"]) as conn:
            current = conn.execute(
                """SELECT 1 FROM pdr_ai_v2_proposal_dispatch j
                   JOIN pdr_ai_v2_proposal_runs r ON r.id=j.run_id
                   WHERE j.run_id=%s AND j.lease_token=%s AND j.lease_until>clock_timestamp()
                   AND r.company_id=%s AND r.user_id=%s AND r.status='running'""",
                (
                    actor.get("runId"),
                    actor.get("leaseToken"),
                    actor["orgId"],
                    actor["userId"],
                ),
            ).fetchone()
        if not current:
            raise PlatformError(409, {"error": "This worker no longer owns the run"})
    url = os.environ.get("GRANTS_PLATFORM_URL", "http://127.0.0.1:3000").rstrip("/")
    content = json.dumps(
        {"actor": actor, "operation": operation, "payload": payload}
    ).encode()
    request = Request(
        url + "/api/internal/grants-platform",
        data=content,
        headers={
            "Content-Type": "application/json",
            "Authorization": "Bearer " + credential(),
        },
    )
    timeout_ms = payload.get("timeoutMs", 150_000)
    timeout = min(150_000, max(1, timeout_ms)) / 1000
    try:
        with build_opener(NoRedirect()).open(request, timeout=timeout) as response:
            return json.load(response)
    except HTTPError as exc:
        try:
            body = json.load(exc)
        except ValueError:
            # A proxy error page means the platform could not be reached.
            if exc.code >= 500:
                raise PlatformError(
                    503, {"error": "LaunchStack platform is unavailable"}
                ) from exc
            body = {"error": "LaunchStack platform request rejected"}
        raise PlatformError(exc.code, body) from exc
    except (URLError, TimeoutError) as exc:
        raise PlatformError(
            503, {"error": "LaunchStack platform is unavailable"}
        ) from exc
