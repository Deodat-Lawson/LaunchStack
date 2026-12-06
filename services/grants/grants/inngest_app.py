"""Native Inngest lifetime of a Grants run, served at /api/inngest."""

import asyncio
import json
import logging
import os
from datetime import timedelta

import inngest
import inngest.fast_api
from fastapi import FastAPI

from . import inngest_steps as steps

log = logging.getLogger(__name__)
client = inngest.Inngest(app_id="launchstack-grants", app_version=steps.REVISION)
app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)


class Finished(Exception):
    def __init__(self, result):
        self.result = result


async def native_action(target, action, *args):
    try:
        return await asyncio.to_thread(steps.leased, target, action, *args)
    except (inngest.RetryAfterError, inngest.NonRetriableError):
        raise
    except Exception:
        # Database, validation and model exceptions can include private input.
        # Product state/logs carry diagnostics. The broker sees an opaque failure.
        log.exception("Native Grants callback failed for %s", target.run_id)
        raise RuntimeError("The Grants background step could not finish") from None


async def task(ctx, target, key, action, *args):
    value = await ctx.step.run(key, native_action, target, action, *args)
    if "stop" in value:
        raise Finished({"status": value["stop"]})
    return value


async def qualification(ctx, target):
    previous_request = None
    for revision in range(1, 4):
        await task(
            ctx, target, f"assess-{revision}", steps.assess, revision, previous_request
        )
        gate = await task(
            ctx, target, f"request-review-{revision}", steps.review_state, revision
        )
        request_id = gate["request_id"]
        # The signed API commits a decision before sending its wakeup. Reread
        # after every event or timeout, including an early/duplicate notification.
        check = 0
        while gate["decision"] is None:
            check += 1
            await ctx.step.wait_for_event(
                f"wait-review-{revision}-{check}",
                event="grants/review.decided",
                if_exp=(
                    "async.data.run_id == event.data.run_id && "
                    "async.data.workspace_id == event.data.workspace_id && "
                    f"async.data.request_id == {json.dumps(request_id)} && "
                    f"async.data.revision == {revision}"
                ),
                timeout=timedelta(seconds=min(6 * 60 * 60, gate["seconds_left"])),
            )
            gate = await task(
                ctx,
                target,
                f"read-review-{revision}-{check}",
                steps.review_state,
                revision,
                request_id,
            )
        if gate["decision"] == "revise" and revision < 3:
            previous_request = request_id
            continue
        name = (
            "open-approved-draft"
            if gate["decision"] == "approve"
            else "close-assessment"
        )
        return await task(ctx, target, name, steps.finish_review, revision, request_id)
    raise AssertionError("Unreachable qualification outcome")


async def on_failure(ctx: inngest.Context):
    event = ctx.event.data
    original = event.get("event") or {}
    if original.get("name") != "grants/run.requested":
        return
    target = steps.Target.parse(original.get("data"), event.get("run_id"))
    if target:
        await ctx.step.run("record-failure", asyncio.to_thread, steps.failed, target)


@client.create_function(
    fn_id="grants-workflow-v1",
    trigger=inngest.TriggerEvent(event="grants/run.requested"),
    idempotency="event.data.workspace_id + ':' + event.data.run_id + ':' + event.data.revision",
    concurrency=[
        inngest.Concurrency(limit=2, key="event.data.workspace_id"),
        inngest.Concurrency(limit=8),
    ],
    retries=8,
    on_failure=on_failure,
)
async def grants_workflow(ctx: inngest.Context):
    target = steps.Target.parse(ctx.event.data, ctx.run_id)
    if not target:
        return {"status": "ignored"}
    try:
        plan = await task(ctx, target, "load-run", steps.start)
        kind = plan["kind"]
        if kind == "qualify":
            return await qualification(ctx, target)
        if kind in ("draft", "rewrite"):
            for section_id in plan["section_ids"]:
                await task(
                    ctx, target, f"{kind}:{section_id}", steps.work_item, section_id
                )
        else:
            await task(ctx, target, kind, steps.work_item)
        return await task(ctx, target, "complete-run", steps.complete)
    except Finished as done:
        return done.result


@app.get("/healthz")
def health():
    return {"status": "ok", "revision": steps.REVISION}


inngest.fast_api.serve(
    app,
    client,
    [grants_workflow],
    serve_origin=os.getenv("INNGEST_SERVE_ORIGIN") or None,
)
