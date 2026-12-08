import { BetterAuthError } from "better-auth";
import { APIError } from "better-auth/api";
import type { jwt } from "better-auth/plugins";

/** Preserve the JWT middleware and type only its archived-key session failure. */
export function normalizeJwtSessionSigningError(plugin: ReturnType<typeof jwt>) {
    return {
        ...plugin,
        hooks: {
            ...plugin.hooks,
            after: plugin.hooks.after.map(hook => ({
                ...hook,
                handler: new Proxy(hook.handler, {
                    async apply(target, receiver, args) {
                        try {
                            return await (Reflect.apply(target, receiver, args) as ReturnType<
                                typeof hook.handler
                            >);
                        } catch (error) {
                            const [ctx] = args as [{ path?: unknown } | undefined];
                            if (
                                ctx?.path === "/get-session" &&
                                error instanceof BetterAuthError &&
                                error.message.startsWith("Failed to decrypt private key.")
                            ) {
                                throw new APIError("INTERNAL_SERVER_ERROR", {
                                    code: "AUTH_SESSION_SIGNING_KEY_UNAVAILABLE",
                                    message: "Session signing key is unavailable.",
                                });
                            }
                            throw error;
                        }
                    },
                }),
            })),
        },
    };
}
