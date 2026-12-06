"""Opt-in end-to-end checks against an isolated, seeded local Next and Grants stack."""

import http.cookiejar
import json
import os
import time
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import HTTPCookieProcessor, Request, build_opener
from uuid import uuid4

import psycopg
import pytest
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb


class Client:
    def __init__(self, base, label, report):
        self.base = base
        self.label = label
        self.jar = http.cookiejar.CookieJar()
        self.opener = build_opener(HTTPCookieProcessor(self.jar))
        self.report = report
        self.org = None

    def request(self, method, path, body=None, status=200):
        url = self.base + (
            path if path.startswith("/api/") else "/api/proposals" + path
        )
        headers = {"Origin": self.base, "Content-Type": "application/json"}
        req = Request(
            url,
            method=method,
            headers=headers,
            data=json.dumps(body).encode() if body is not None else None,
        )
        self.jar.add_cookie_header(req)
        if self.org:
            cookies = req.get_header("Cookie", "")
            cookies = "; ".join(
                c
                for c in cookies.split("; ")
                if c and not c.startswith("pdr_active_company=")
            )
            req.add_unredirected_header(
                "Cookie", cookies + "; pdr_active_company=" + str(self.org)
            )
        try:
            response = self.opener.open(req, timeout=120)
        except HTTPError as err:
            response = err
        with response:
            data = response.read()
            result = (
                json.loads(data)
                if data and "json" in response.headers.get("Content-Type", "")
                else {}
            )
            observed = response.status
        # Record routes/statuses only; Better Auth can return a sign-in token.
        self.report.append(
            {"actor": self.label, "method": method, "path": path, "status": observed}
        )
        print(f"{self.label} {method} {path} -> {observed}", flush=True)
        assert observed == status, (
            f"{path}: {observed}, {result.get('error', result.get('message', 'unexpected response'))}"
        )
        return result

    def sign_in(self, password):
        self.request(
            "POST",
            "/api/auth/sign-in/email",
            {
                "email": self.label + "@launchstack.test",
                "password": password,
            },
        )


@pytest.fixture
def workspace():
    base = os.getenv("GRANTS_HTTP_TEST_URL")
    if not base:
        pytest.skip(
            "Set GRANTS_HTTP_TEST_URL and GRANTS_TEST_DATABASE_URL for the isolated HTTP suite"
        )
    dsn = os.environ["GRANTS_TEST_DATABASE_URL"]
    assert urlsplit(base).hostname in {"localhost", "127.0.0.1", "::1"}
    assert urlsplit(dsn).hostname in {"localhost", "127.0.0.1", "::1"}
    report = []
    token = uuid4().hex[:12]
    with psycopg.connect(dsn, row_factory=dict_row, autocommit=True) as db:
        company = db.execute(
            "INSERT INTO pdr_ai_v2_company (name,slug,\"numberOfEmployees\") VALUES (%s,%s,'1') RETURNING id",
            ("Grants contract " + token, "grants-contract-" + token),
        ).fetchone()["id"]
        admin = Client(base, "admin", report)
        viewer = Client(base, "viewer", report)
        try:
            for client in (admin, viewer):
                who = db.execute(
                    "SELECT id FROM pdr_ai_v2_users WHERE email=%s",
                    (client.label + "@launchstack.test",),
                ).fetchone()
                assert who, (
                    "Seed the disposable database with the LaunchStack development accounts"
                )
                db.execute(
                    """INSERT INTO pdr_ai_v2_user_company_memberships
                              (user_id, company_id, role, last_opened_at) VALUES (%s,%s,%s,'2000-01-01')""",
                    (who["id"], company, client.label),
                )
                client.sign_in(os.environ["DEV_SEED_PASSWORD"])
                client.org = company
            yield db, company, admin, viewer
        finally:
            # The extraction accepted by the test may still hold child rows.
            # Postgres rolls the whole cleanup transaction back on a deadlock.
            for attempt in range(5):
                try:
                    db.execute(
                        "DELETE FROM pdr_ai_v2_company WHERE id=%s AND slug=%s",
                        (company, "grants-contract-" + token),
                    )
                    break
                except psycopg.errors.DeadlockDetected:
                    if attempt == 4:
                        raise
                    time.sleep(0.2 * (attempt + 1))
            if path := os.getenv("GRANTS_HTTP_TEST_REPORT"):
                with open(path, "w") as fp:
                    json.dump(report, fp, indent=2)


def test_existing_contracts(workspace):
    db, org, admin, viewer = workspace
    anonymous = Client(admin.base, "anonymous", admin.report)
    anonymous.request("GET", "/counts", status=401)
    assert admin.request("GET", "/counts") == {
        "profileReady": False,
        "applications": 0,
        "funders": 0,
        "library": 0,
    }
    assert "profile" in admin.request("GET", "/api/company/profile")
    initial = admin.request("GET", "/home")
    assert initial["todo"][0]["copy"] == {"key": "profile", "sources": 0}

    admin.request("POST", "/api/company/profile", {}, 202)
    fact = {
        "path": "profile.facts.mission",
        "label": "Mission",
        "value": "Serve local families",
    }
    viewer.request("PATCH", "/api/company/profile/facts", fact, 403)
    profile = admin.request("PATCH", "/api/company/profile/facts", fact)["profile"]
    assert any(f["value"] == fact["value"] for f in profile["facts"])
    admin.request("POST", "/funders", {"title": "Missing name"}, status=400)
    f = admin.request(
        "POST",
        "/funders",
        {"title": "Seed fund", "funder": "Community Trust", "amountMax": 4000},
        201,
    )["funder"]
    funder_id = f["id"]
    assert f["status"] == "saved" and f["amountMax"] == 4000
    assert (
        admin.request("PATCH", f"/funders/{funder_id}", {"status": "candidate"})[
            "funder"
        ]["status"]
        == "candidate"
    )
    found = admin.request("GET", "/funders?status=candidate")
    assert found["funders"][0]["id"] == funder_id and set(found["sources"]) == {
        "grantsGov",
        "web",
    }

    response = admin.request("POST", "/applications", {"opportunityId": funder_id}, 201)
    app = response["application"]
    assert (
        response["run"] is None
        and app["title"] == "Seed fund"
        and app["opportunityId"] == funder_id
    )
    prefix = "/applications/" + app["id"]
    admin.request("POST", prefix + "/export", {}, 409)
    section = admin.request(
        "POST",
        prefix + "/sections",
        {"question": "Who benefits?", "wordLimit": 50},
        201,
    )["section"]
    sp = prefix + "/sections/" + section["id"]
    admin.request("PATCH", sp, {"status": "approved", "draft": None}, status=409)
    answer = "One hundred families can participate."
    assert (
        admin.request("PATCH", sp, {"draft": answer, "status": "approved"})["section"][
            "status"
        ]
        == "approved"
    )
    assert (
        admin.request("PATCH", sp, {"draft": answer})["section"]["status"] == "approved"
    )
    assert (
        admin.request("PATCH", sp, {"draft": answer + " Enrollment is free."})[
            "section"
        ]["status"]
        == "edited"
    )
    assert not admin.request("GET", prefix)["application"]["requirements"][0]["done"]
    assert (
        admin.request(
            "PATCH", prefix, {"title": "A local proposal", "deadline": "2027-02-28"}
        )["application"]["deadline"]
        == "2027-02-28"
    )
    admin.request("PATCH", prefix, {"deadline": "2027-02-31"}, status=400)

    item = admin.request("POST", sp + "/library", {"tags": [" youth "]}, 201)["item"]
    assert (
        item["tags"] == ["youth"]
        and item["sourceApplicationTitle"] == "A local proposal"
    )
    second = admin.request(
        "POST", "/library", {"question": "Who?", "answer": "Local families"}, 201
    )["item"]
    assert admin.request("PATCH", "/library/" + second["id"], {"tags": ["families"]})[
        "item"
    ]["tags"] == ["families"]
    assert admin.request("DELETE", "/library/" + second["id"])["ok"]

    owner = db.execute(
        'SELECT "userId" AS auth_id FROM pdr_ai_v2_users WHERE email=%s',
        ("admin@launchstack.test",),
    ).fetchone()["auth_id"]
    # Pre-migration library values are JSON arrays, section drafts carry old
    # camelCase citation metadata, and old records can have null updated_at.
    source = db.execute(
        """INSERT INTO pdr_ai_v2_document (company_id,title,url,category)
                           VALUES (%s,'Verification source','local://fixture.md','Reports') RETURNING id""",
        (org,),
    ).fetchone()["id"]
    quote = "The signed assessment identifies 100 local families."
    e = {
        "n": 1,
        "title": "Verification source",
        "documentId": source,
        "quote": quote,
        "page": 3,
        "url": None,
    }
    db.execute(
        "INSERT INTO pdr_ai_v2_document_context_chunks(document_id,content) VALUES (%s,%s)",
        (source, quote),
    )
    legacy = "legacy-" + uuid4().hex
    db.execute(
        """INSERT INTO pdr_ai_v2_proposal_library_items
                  (id,company_id,created_by_user_id,question,answer,evidence)
                  VALUES (%s,%s,%s,'A legacy question','An earlier answer',%s)""",
        (legacy, org, owner, Jsonb([e])),
    )
    metadata = {
        "cites": [1],
        "gaps": [],
        "evidence": [e],
        "sourceDocumentIds": [source],
        "modelId": "legacy-model",
    }
    db.execute(
        "UPDATE pdr_ai_v2_proposal_sections SET draft_meta=%s WHERE company_id=%s AND id=%s",
        (Jsonb(metadata), org, section["id"]),
    )
    assert admin.request("GET", prefix)["application"]["sectionList"][0]["evidence"][0][
        "href"
    ].endswith("d" + str(source))
    legacy_item = next(
        r for r in admin.request("GET", "/library")["items"] if r["id"] == legacy
    )
    assert legacy_item["evidence"][0]["quote"] == quote and legacy_item["updatedAt"]
    assert admin.request(
        "PATCH", "/library/" + legacy, {"answer": "An edited legacy answer"}
    )["item"]["answer"].startswith("An edited")
    md = admin.request("GET", prefix + "/markdown")
    assert (
        md["filename"] == "A-local-proposal.md"
        and "Sources: [E1]" in md["markdown"]
        and quote in md["markdown"]
    )
    exported = admin.request("POST", prefix + "/export", {})["application"]
    assert exported["exportedDocumentId"] and exported["exportedHref"].endswith(
        str(exported["exportedDocumentId"])
    )
    assert (
        admin.request("POST", prefix + "/export", {})["application"][
            "exportedDocumentId"
        ]
        == exported["exportedDocumentId"]
    )
    # The publisher is an independent LaunchStack service; the exported
    # Markdown must exist in its Sources catalog as well as in Grants.
    published_sources = admin.request("GET", "/sources?q=local%20proposal")["sources"]
    assert exported["exportedDocumentId"] in {d["id"] for d in published_sources}
    # Unused legacy quote metadata must not block a Markdown copy, contribute
    # text to it, or escape in the accompanying application detail.
    unusable_quote = {
        **e,
        "n": 2,
        "documentId": 9007199254740990,
        "quote": "Unrelated old snippet",
    }
    db.execute(
        "UPDATE pdr_ai_v2_proposal_sections SET draft_meta=%s WHERE id=%s AND company_id=%s",
        (Jsonb({**metadata, "evidence": [e, unusable_quote]}), section["id"], org),
    )
    assert (
        unusable_quote["quote"]
        not in admin.request("GET", prefix + "/markdown")["markdown"]
    )
    exported_with_legacy = admin.request("POST", prefix + "/export", {})["application"]
    assert exported_with_legacy["sectionList"][0]["evidence"] == [
        {**e, "href": "/employer/documents?source=d" + str(source)}
    ]
    version = db.execute(
        """INSERT INTO pdr_ai_v2_document_versions (document_id,version_number,url,mime_type)
                            VALUES (%s,1,'local://fixture.md','text/markdown') RETURNING id""",
        (source,),
    ).fetchone()["id"]
    db.execute(
        "UPDATE pdr_ai_v2_proposal_sections SET draft_meta=%s WHERE id=%s AND company_id=%s",
        (
            Jsonb({**metadata, "evidence": [{**e, "versionId": version}]}),
            section["id"],
            org,
        ),
    )
    assert admin.request("GET", prefix)["application"]["sectionList"][0]["evidence"][0][
        "href"
    ] == (f"/api/documents/{source}/versions/{version}/content")

    history = "/api/workspace/history"
    old_run, active_run = [str(uuid4()) for _ in range(2)]
    for identifier, status in ((old_run, "completed"), (active_run, "running")):
        db.execute(
            """INSERT INTO pdr_ai_v2_proposal_runs
                      (id,company_id,user_id,application_id,kind,status,summary)
                      VALUES (%s,%s,%s,%s,'review',%s,%s)""",
            (
                identifier,
                org,
                owner,
                app["id"],
                status,
                Jsonb({"headline": "Original review"}),
            ),
        )
    page = admin.request("GET", history + "?kind=proposals&limit=50")
    assert not page["degraded"]
    visible = {r["refId"]: r for r in page["entries"]}
    assert visible[old_run]["title"] == "Review — A local proposal"
    assert (
        visible[old_run]["subtitle"] == "Original review"
        and visible[old_run]["status"] == "done"
    )
    assert (
        admin.request("DELETE", history + "/proposals/" + active_run, status=409)[
            "code"
        ]
        == "run_active"
    )
    viewer.request(
        "PATCH",
        f"/api/company/profile/sources/{source}",
        {"override": "set_aside"},
        403,
    )
    admin.request(
        "PATCH", f"/api/company/profile/sources/{source}", {"override": "set_aside"}
    )

    # Restrict the source to the admin. Its older derived prose becomes
    # inaccessible to a same-tenant reader and may no longer be exported
    # to the workspace-wide destination.
    db.execute(
        "INSERT INTO pdr_ai_v2_document_settings(document_id,company_id,restricted,updated_by) VALUES (%s,%s,true,%s)",
        (source, org, owner),
    )
    db.execute(
        """INSERT INTO pdr_ai_v2_document_grants(document_id,company_id,principal_type,principal_id,level,granted_by)
                  VALUES (%s,%s,'role','admin','view',%s)""",
        (source, org, owner),
    )
    assert admin.request("GET", "/sources?q=Verification")["sources"][0]["id"] == source
    assert viewer.request("GET", "/sources?q=Verification") == {"sources": []}
    visible_items = {r["id"]: r for r in viewer.request("GET", "/library")["items"]}
    assert legacy not in visible_items
    # This earlier manual answer is independently shareable. Its origin
    # acquired private evidence later, so the reader cannot see that link.
    assert visible_items[item["id"]]["sourceApplicationTitle"] is None
    assert visible_items[item["id"]]["sourceApplicationId"] is None
    assert viewer.request("GET", "/funders")["funders"][0]["applicationId"] is None
    assert viewer.request("GET", "/home")["lastRunAt"] is None
    viewer.request("GET", prefix, status=404)
    viewer.request("PATCH", sp, {"draft": "replacement"}, status=404)
    assert all(
        r["id"] != app["id"]
        for r in viewer.request("GET", "/applications")["applications"]
    )
    viewer.request(
        "POST", "/applications", {"title": "Denied", "requestDocumentId": source}, 403
    )
    assert not viewer.request("GET", history + "?kind=proposals")["entries"]
    viewer.request("DELETE", history + "/proposals/" + old_run, status=404)
    assert admin.request("DELETE", history + "/proposals/" + old_run)["success"]
    admin.request("DELETE", history + "/proposals/" + old_run, status=404)
    denied = admin.request("POST", prefix + "/export", {}, 403)
    assert denied["code"] == "export_audience_denied"
    imported = admin.request(
        "POST",
        "/applications",
        {"title": "From a Source", "requestDocumentId": source},
        201,
    )
    assert (
        imported["application"]["requestText"] == quote
        and imported["run"]["kind"] == "extract"
    )
    assert imported["run"]["applicationId"] == imported["application"]["id"]
    # The cross-tenant subject remains a valid signed-in member; changing
    # active workspace makes the exact same application ID unreachable.
    admin.org = db.execute(
        "SELECT company_id FROM pdr_ai_v2_users WHERE email=%s",
        ("admin@launchstack.test",),
    ).fetchone()["company_id"]
    admin.request("GET", prefix, status=404)
    admin.request("DELETE", "/funders/" + funder_id, status=404)
    admin.org = org
    assert admin.request("DELETE", sp)["ok"] and admin.request("DELETE", prefix)["ok"]
    assert admin.request("DELETE", "/funders/" + funder_id)["ok"]
