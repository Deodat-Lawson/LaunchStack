import assert from "node:assert/strict";
import test from "node:test";
import { scalarRewriteWireShape } from "./vantage-scalar-rewrite-probe.mjs";
const task = {
    role: "system",
    content:
        "Shorten only the text at $.topics[0].whyNow in the supplied generated brief to at most 160 characters. The field currently contains 176 characters.",
};
const schema = { role: "system", content: "Return only JSON matching this schema" };
const body = value =>
    Buffer.from(
        JSON.stringify({
            choices: [{ finish_reason: "stop", message: { content: JSON.stringify(value) } }],
        })
    );
test("finds target after schema across normalized instruction messages", () => {
    for (const instruction of [
        task,
        { ...task, role: "developer", content: [{ type: "text", text: task.content }] },
    ]) {
        const result = scalarRewriteWireShape(
            { messages: [schema, instruction] },
            body({ whyNow: "A decision is due." }),
            "fixture",
            200
        );
        assert.equal(result.field, "$.topics[0].whyNow");
        assert.equal(result.originalLength, 176);
        assert.equal(result.responseShape, "expected_string");
        assert.equal(result.returnedLength, 18);
    }
});
test("ignores draft instructions and fails unknown or ambiguous targets", () => {
    for (const messages of [
        [schema, { ...task, role: "user" }],
        [task, task],
    ]) {
        const result = scalarRewriteWireShape(
            { messages },
            body({ whyNow: "private text" }),
            "fixture",
            200
        );
        assert.equal(result.field, null);
        assert.equal(result.responseShape, "unknown_target");
        assert.equal(result.returnedLength, null);
        assert.ok(!JSON.stringify(result).includes("private text"));
    }
});
test("reports a wrong response field without persisting content", () => {
    const result = scalarRewriteWireShape(
        { messages: [schema, task] },
        body({ label: "private" }),
        "fixture",
        200
    );
    assert.equal(result.responseShape, "unexpected_json");
    assert.equal(result.returnedLength, null);
    assert.ok(!JSON.stringify(result).includes("private"));
});
