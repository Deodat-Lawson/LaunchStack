import { betterAuth, BetterAuthError } from "better-auth";
import { createAuthMiddleware } from "better-auth/api";
import { memoryAdapter } from "better-auth/adapters/memory";
import { jwt } from "better-auth/plugins";
import { normalizeJwtSessionSigningError } from "~/server/auth/jwt-session-error";

const BASE = "http://localhost:3997";
const OLD_SECRET = "synthetic-old-auth-secret-0123456789abcdef";
const NEW_SECRET = "synthetic-new-auth-secret-fedcba9876543210";
const ACCOUNT = {
    email: "jwt-session@example.test",
    password: "synthetic-password-012345",
    name: "JWT test",
};
type MemoryRows = Record<string, Record<string, unknown>[]>;
function fixture(secret: string, rows: MemoryRows, plugin = jwt()) {
    return betterAuth({
        baseURL: BASE,
        secret,
        database: memoryAdapter(rows),
        emailAndPassword: { enabled: true },
        logger: { disabled: true },
        plugins: [normalizeJwtSessionSigningError(plugin)],
    });
}
async function session(auth: ReturnType<typeof fixture>, create: boolean) {
    const response = await auth.handler(
        new Request(BASE + "/api/auth/" + (create ? "sign-up/email" : "sign-in/email"), {
            method: "POST",
            headers: { origin: BASE, "content-type": "application/json" },
            body: JSON.stringify(ACCOUNT),
        })
    );
    expect(response.status).toBe(200);
    const cookies = response.headers
        .getSetCookie()
        .map(cookie => cookie.split(";")[0])
        .join("; ");
    return auth.handler(
        new Request(BASE + "/api/auth/get-session", { headers: { origin: BASE, cookie: cookies } })
    );
}

describe("JWT get-session signing errors", () => {
    it("returns a typed failure for an archived key under a different secret and preserves the key", async () => {
        const rows: MemoryRows = { user: [], session: [], account: [], verification: [], jwks: [] };
        const oldAuth = fixture(OLD_SECRET, rows);
        expect((await session(oldAuth, true)).status).toBe(200);
        expect(rows.jwks).toHaveLength(1);
        const originalKeys = structuredClone(rows.jwks);
        const auth = fixture(NEW_SECRET, rows);
        const response = await session(auth, false);
        expect(response.status).toBe(500);
        expect(await response.json()).toEqual({
            code: "AUTH_SESSION_SIGNING_KEY_UNAVAILABLE",
            message: "Session signing key is unavailable.",
        });
        expect(rows.jwks).toEqual(originalKeys);
        expect(rows.session).toHaveLength(2);
    });

    it("creates a working signing key when the new database has none", async () => {
        const rows: MemoryRows = { user: [], session: [], account: [], verification: [], jwks: [] };
        const response = await session(fixture(NEW_SECRET, rows), true);
        expect(response.status).toBe(200);
        expect(response.headers.get("set-auth-jwt")?.split(".")).toHaveLength(3);
        expect(response.headers.get("access-control-expose-headers")).toContain("set-auth-jwt");
        expect(rows.jwks).toHaveLength(1);
        const body = (await response.json()) as { user: { email: string } };
        expect(body.user.email).toBe(ACCOUNT.email);
    });

    it("keeps an existing signing key working with its original secret", async () => {
        const rows: MemoryRows = { user: [], session: [], account: [], verification: [], jwks: [] };
        expect((await session(fixture(OLD_SECRET, rows), true)).status).toBe(200);
        const originalKeys = structuredClone(rows.jwks);
        const response = await session(fixture(OLD_SECRET, rows), false);
        expect(response.status).toBe(200);
        expect(response.headers.get("set-auth-jwt")?.split(".")).toHaveLength(3);
        expect(response.headers.get("access-control-expose-headers")).toContain("set-auth-jwt");
        expect(rows.jwks).toEqual(originalKeys);
    });
});

describe("JWT error normalization boundary", () => {
    it("preserves the plugin endpoints, matcher and middleware options", () => {
        const plugin = jwt();
        const normalized = normalizeJwtSessionSigningError(plugin);
        expect(normalized.id).toBe(plugin.id);
        expect(normalized.endpoints).toBe(plugin.endpoints);
        expect(normalized.schema).toBe(plugin.schema);
        expect(normalized.options).toBe(plugin.options);
        expect(normalized.hooks.after[0]!.matcher).toBe(plugin.hooks.after[0]!.matcher);
        expect(normalized.hooks.after[0]!.handler.options).toBe(
            plugin.hooks.after[0]!.handler.options
        );
    });

    it.each([
        new Error("Failed to decrypt private key. Synthetic generic error."),
        new BetterAuthError("Synthetic unrelated signing failure."),
    ])("preserves unrelated get-session exceptions", async failure => {
        const plugin = jwt();
        plugin.hooks.after[0]!.handler = createAuthMiddleware(async () => {
            throw failure;
        });
        const rows: MemoryRows = { user: [], session: [], account: [], verification: [], jwks: [] };
        const quiet = jest.spyOn(console, "error").mockImplementation(() => undefined);
        try {
            const response = await session(fixture(NEW_SECRET, rows, plugin), true);
            expect(response.status).toBe(500);
            expect(await response.text()).not.toContain("AUTH_SESSION_SIGNING_KEY_UNAVAILABLE");
            expect(quiet).toHaveBeenCalledWith("# SERVER_ERROR: ", failure);
        } finally {
            quiet.mockRestore();
        }
    });

    it("leaves the same decryption exception outside get-session untouched", async () => {
        const failure = new BetterAuthError(
            "Failed to decrypt private key. Synthetic other route."
        );
        const plugin = jwt();
        plugin.hooks.after[0]!.matcher = ctx => ctx.path === "/ok";
        plugin.hooks.after[0]!.handler = createAuthMiddleware(async () => {
            throw failure;
        });
        const rows: MemoryRows = { user: [], session: [], account: [], verification: [], jwks: [] };
        const quiet = jest.spyOn(console, "error").mockImplementation(() => undefined);
        try {
            const response = await fixture(NEW_SECRET, rows, plugin).handler(
                new Request(BASE + "/api/auth/ok")
            );
            expect(response.status).toBe(500);
            expect(await response.text()).not.toContain("AUTH_SESSION_SIGNING_KEY_UNAVAILABLE");
            expect(quiet).toHaveBeenCalledWith("# SERVER_ERROR: ", failure);
        } finally {
            quiet.mockRestore();
        }
    });
});
