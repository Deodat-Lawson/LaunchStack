"""Loopback-only model, embedding and Grants.gov endpoints for the HTTP acceptance test."""

import json
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

TITLE = "Community Literacy Award"
EVIDENCE = "The signed board resolution appoints River Trust as fiscal sponsor for the community literacy program. It serves 120 readers."
REQUEST = "Describe the literacy program and its fiscal sponsor. Explain how many readers the program reaches."
SECTIONS = [
    {
        "key": "program",
        "question": "Describe the literacy program and its fiscal sponsor.",
        "guidance": None,
        "wordLimit": 200,
        "required": True,
    },
    {
        "key": "reach",
        "question": "How many readers does the program reach?",
        "guidance": None,
        "wordLimit": 100,
        "required": True,
    },
]


def result(name, prompt):
    if name == "funder_plan":
        return {
            "keywords": ["literacy"],
            "applicantType": "nonprofit",
            "geography": None,
            "rationale": "Community literacy",
        }
    if name == "funder_fit":
        return {
            "scores": [
                {
                    "externalId": "18290",
                    "score": 92,
                    "why": ["Literacy focus"],
                    "concerns": [],
                }
            ]
        }
    if name == "grant_request":
        return {
            "title": TITLE,
            "funder": "Reading Fund",
            "summary": REQUEST,
            "deadline": "2030-12-31",
            "amountMin": None,
            "amountMax": 10000,
            "eligibility": ["Fiscal sponsor required"],
            "sections": SECTIONS,
            "attachments": [],
            "format": [],
        }
    if name in ("section_rewrite", "section_draft"):
        if "NUMBERED" not in prompt.upper() and "EVIDENCE" not in prompt.upper():
            raise ValueError("Missing evidence prompt")
        return {
            "draft": (
                "River Trust sponsors our community literacy program, which serves 120 readers."
                if name == "section_rewrite"
                else "Our community literacy program serves 120 readers with fiscal sponsorship from River Trust."
            ),
            "cites": [1],
            "gaps": [],
        }
    if name == "application_review":
        return {
            "summary": "The proposal names its sponsor and reports its reach.",
            "findings": [],
        }
    if name == "grant_evidence_plan":
        notice = prompt.split("GOVERNING NOTICE\n", 1)[1].split(
            "\n\nREVIEWER FEEDBACK", 1
        )[0]
        notice = notice.splitlines()[0].partition(": ")[2] or notice
        return {
            "complete": True,
            "criteria": [
                {
                    "criterionId": key,
                    "noticeQuote": notice,
                    "check": check,
                    "query": query,
                    "required": True,
                }
                for key, check, query in (
                    (
                        "sponsor",
                        "Does the signed resolution identify the fiscal sponsor?",
                        "signed resolution fiscal sponsor",
                    ),
                    (
                        "coverage",
                        "Does the sponsorship cover the literacy project?",
                        "community literacy project fiscal sponsorship",
                    ),
                )
            ],
        }
    if name == "grant_evidence_check":
        cited = "River Trust" in prompt
        return {
            "observations": [
                {
                    "status": "met" if cited else "unknown",
                    "reason": (
                        "The signed resolution identifies River Trust as the project's fiscal sponsor."
                        if cited
                        else "The excerpts do not establish fiscal sponsorship."
                    ),
                    "cites": [1] if cited else [],
                }
            ]
        }
    if name == "grant_assessment":
        return {
            "summary": "The board resolution names the fiscal sponsor.",
            "findings": [
                {
                    "condition": "Fiscal sponsorship",
                    "status": "met",
                    "reason": "River Trust is named in the signed resolution.",
                    "cites": [1],
                }
            ],
        }
    raise ValueError("Unknown fixture schema: " + name)


class Handler(BaseHTTPRequestHandler):
    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        if self.path.endswith("/search2"):
            value = {
                "data": {
                    "hitCount": 1,
                    "oppHits": [
                        {
                            "id": "18290",
                            "title": TITLE,
                            "agencyName": "Reading Fund",
                            "closeDate": "12/31/2030",
                            "oppStatus": "posted",
                        }
                    ],
                }
            }
        elif self.path.endswith("/fetchOpportunity"):
            value = {
                "data": {
                    "synopsis": {
                        "synopsisDesc": REQUEST,
                        "applicantEligibilityDesc": "Fiscal sponsorship required",
                        "awardCeiling": 10000,
                    }
                }
            }
        elif self.path.endswith("/embeddings"):
            texts = body["input"]
            n = len(texts) if isinstance(texts, list) else 1
            value = {
                "object": "list",
                "data": [
                    {
                        "object": "embedding",
                        "index": i,
                        "embedding": [1.0] + [0.0] * 1535,
                    }
                    for i in range(n)
                ],
                "model": body["model"],
                "usage": {"prompt_tokens": 10, "total_tokens": 10},
            }
        elif self.path.endswith("/chat/completions"):
            prompt = json.dumps(body.get("messages", []))
            name = body.get("response_format", {}).get("json_schema", {}).get(
                "name"
            ) or (body.get("tools") or [{}])[0].get("function", {}).get("name")
            if not name:
                name = next(
                    (
                        s
                        for s in [
                            "grant_request",
                            "grant_assessment",
                            "grant_evidence_plan",
                            "grant_evidence_check",
                            "section_draft",
                            "section_rewrite",
                            "application_review",
                            "funder_plan",
                            "funder_fit",
                        ]
                        if s in prompt
                    ),
                    "",
                )
            if name in {"grant_evidence_plan", "grant_evidence_check"}:
                prompt = next(
                    m["content"]
                    for m in reversed(body["messages"])
                    if m["role"] == "user"
                )
            text = json.dumps(result(name, prompt))
            message = {"role": "assistant", "content": text}
            if body.get("tools"):
                message["tool_calls"] = [
                    {
                        "id": "call_fixture",
                        "type": "function",
                        "function": {"name": name, "arguments": text},
                    }
                ]
            print(f"fixture model={body['model']} schema={name}", flush=True)
            time.sleep(1.0)
            value = {
                "id": "fixture",
                "object": "chat.completion",
                "created": int(time.time()),
                "model": body["model"],
                "choices": [{"index": 0, "message": message, "finish_reason": "stop"}],
                "usage": {
                    "prompt_tokens": 80,
                    "completion_tokens": 20,
                    "total_tokens": 100,
                },
            }
        else:
            self.send_error(404)
            return
        data = json.dumps(value).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


if __name__ == "__main__":
    ThreadingHTTPServer(("127.0.0.1", 8477), Handler).serve_forever()
