/** Extract only trusted instructions and content-free observations for the local relay. */
export function scalarRewriteWireShape(payload, body, phase, httpStatus) {
    const text = content =>
        typeof content === "string"
            ? content
            : Array.isArray(content)
              ? content.map(part => (typeof part?.text === "string" ? part.text : "")).join("")
              : "";
    const pattern =
        /Shorten only the text at (\$\.[\w.[\]]+) in the supplied generated brief to at most (\d+) characters\. The field currently contains (\d+) characters\./g;
    const targets = (Array.isArray(payload?.messages) ? payload.messages : [])
        .filter(message => message?.role === "system" || message?.role === "developer")
        .flatMap(message => [...text(message.content).matchAll(pattern)]);
    const target = targets.length === 1 ? targets[0] : undefined;
    const detail = {
        phase,
        httpStatus,
        field: target?.[1] ?? null,
        limit: target ? Number(target[2]) : null,
        originalLength: target ? Number(target[3]) : null,
        finishReason: null,
        refused: null,
        responseShape: "unparseable",
        returnedLength: null,
    };
    try {
        const choice = JSON.parse(body.toString("utf8")).choices?.[0];
        detail.finishReason = ["stop", "length", "tool_calls", "content_filter"].includes(
            choice?.finish_reason
        )
            ? choice.finish_reason
            : null;
        detail.refused = Boolean(choice?.message?.refusal);
        const output = JSON.parse(choice?.message?.content);
        if (!target) {
            detail.responseShape = "unknown_target";
            return detail;
        }
        const key = target[1].split(".").at(-1);
        if (
            output &&
            typeof output === "object" &&
            !Array.isArray(output) &&
            Object.keys(output).length === 1 &&
            Object.hasOwn(output, key) &&
            typeof output[key] === "string"
        ) {
            detail.responseShape = "expected_string";
            detail.returnedLength = output[key].trim().length;
        } else detail.responseShape = "unexpected_json";
    } catch {}
    return detail;
}
