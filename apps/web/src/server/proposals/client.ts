import { grantsCredential } from "./credential";

export function grantsRequest(
    actor: { orgId: string; userId: string; role: string; submissionKey?: string },
    method: string,
    path: string,
    body: Record<string, unknown> = {},
    query: Record<string, string> = {}
): Promise<Response> {
    return grantsCredential().then(token =>
        fetch(new URL("/v1/request", process.env.GRANTS_API_URL ?? "http://127.0.0.1:8030"), {
            method: "POST",
            cache: "no-store",
            redirect: "error",
            signal: AbortSignal.timeout(155_000),
            headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
            body: JSON.stringify({ method, path, query, body, actor }),
        })
    );
}
