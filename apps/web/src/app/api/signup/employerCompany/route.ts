import { db } from "~/server/db";
import { company } from "@launchstack/store/schema";
import { users, userCompanyMemberships } from "~/server/db/schema";
import { eq } from "drizzle-orm";
import {
    handleApiError,
    createForbiddenError,
    createSuccessResponse,
    createValidationError,
} from "~/lib/api-utils";
import { setActiveWorkspaceCookie } from "~/lib/active-workspace";
import { ensureTokenAccount } from "~/lib/credits";
import { validateRequestBody, EmployerCompanySignupSchema } from "~/lib/validation";
import { upsertCompanyCredentials, type CredentialUpsertInput } from "@launchstack/llm/embeddings";
import {
    WorkspaceEndpointUrlError,
    assertEndpointUrlAllowed,
} from "~/server/workspace-models/endpoint-url";
import { generateUniqueSlug } from "~/lib/workspace-slug";
import { requireAuthIdentity } from "~/lib/require-workspace-context";
import { localeOfRequest } from "~/i18n/server";
import { translatorFor } from "~/i18n/translate";
import { wordModels } from "~/server/workspace-models/words";

export async function POST(request: Request) {
    const locale = localeOfRequest(request);
    const t = translatorFor(locale, "auth.server.errors");
    try {
        const identity = await requireAuthIdentity();
        if (!identity.success) return identity.response;

        const validation = await validateRequestBody(request, EmployerCompanySignupSchema);
        if (!validation.success) return validation.response;
        const {
            name,
            email,
            companyName,
            numberOfEmployees,
            embeddingIndexKey,
            embeddingOpenAIApiKey,
            embeddingOpenAIBaseUrl,
            embeddingHuggingFaceApiKey,
            embeddingOllamaBaseUrl,
            embeddingOllamaModel,
        } = validation.data;
        const userId = identity.data.authUserId;

        // Names are unique only by this check — the column carries no database
        // constraint. The signup form pre-fills an available suggestion and
        // lets the person edit it, so a conflict here is now something they
        // can see and fix rather than a dead end.
        const [existingCompany] = await db
            .select()
            .from(company)
            .where(eq(company.name, companyName));

        if (existingCompany) {
            return createValidationError(t("companyExists"));
        }

        // A key is only ever sent to the address it was entered with, so one
        // without an address could never be used.
        if (embeddingOpenAIApiKey?.trim() && !embeddingOpenAIBaseUrl?.trim()) {
            return createValidationError(t("embeddingEndpointForKey"));
        }

        // Same address policy as Models & usage › API keys, checked before the
        // company row exists so a bad address doesn't leave one behind.
        let openAIBaseUrl: string | undefined;
        if (embeddingOpenAIBaseUrl?.trim()) {
            try {
                openAIBaseUrl = await assertEndpointUrlAllowed(embeddingOpenAIBaseUrl);
            } catch (urlErr) {
                if (urlErr instanceof WorkspaceEndpointUrlError) {
                    return createValidationError(wordModels(urlErr.message, locale));
                }
                throw urlErr;
            }
        }

        // Someone who already has an account can reach this page too: signed
        // in from /signup, or back on it after their first workspace. One
        // login has exactly one `users` row, so for them this makes another
        // workspace on that row (as POST /api/workspaces does) instead of a
        // second row the unique key refuses.
        const [existingUser] = await db
            .select({ id: users.id })
            .from(users)
            .where(eq(users.userId, userId));

        if (existingUser) {
            // Same rule as POST /api/workspaces: an account whose every
            // membership is pending or suspended waits for approval first.
            const memberships = await db
                .select({ status: userCompanyMemberships.status })
                .from(userCompanyMemberships)
                .where(eq(userCompanyMemberships.userId, BigInt(existingUser.id)));
            if (memberships.length > 0 && !memberships.some(m => m.status === "active")) {
                return createForbiddenError(t("membershipsPending"));
            }
        }

        const slug = await generateUniqueSlug(companyName);

        // The workspace, the person and their membership land together or not
        // at all, so a failed attempt leaves no empty workspace holding the name.
        const created = await db.transaction(async tx => {
            const [newCompany] = await tx
                .insert(company)
                .values({
                    name: companyName,
                    slug,
                    // `?? ""` first so the `||` default (which must also catch
                    // empty strings) operates on a plain string.
                    numberOfEmployees: (numberOfEmployees ?? "") || "0",
                    embeddingIndexKey: (embeddingIndexKey?.trim() ?? "") || null,
                })
                .returning({ id: company.id });
            if (!newCompany) return null;

            const newCompanyId = BigInt(newCompany.id);
            let userRowId = existingUser?.id;
            if (userRowId === undefined) {
                // A second click can race the first: whichever loses finds the
                // row the winner wrote and joins it rather than failing.
                const [insertedUser] = await tx
                    .insert(users)
                    .values({ userId, companyId: newCompanyId, name, email })
                    .onConflictDoNothing({ target: users.userId })
                    .returning({ id: users.id });
                userRowId = insertedUser?.id;
                if (userRowId === undefined) {
                    const [winner] = await tx
                        .select({ id: users.id })
                        .from(users)
                        .where(eq(users.userId, userId));
                    userRowId = winner?.id;
                }
            }
            if (userRowId === undefined) {
                throw new Error("Signup could not find or create the user row.");
            }

            await tx.insert(userCompanyMemberships).values({
                userId: BigInt(userRowId),
                companyId: newCompanyId,
                role: "owner",
                status: "active",
            });
            return { id: newCompany.id, companyId: newCompanyId };
        });

        if (!created) {
            console.error("Company creation returned no data. Database insert failed.");
            return createValidationError(t("createCompanyFailed"));
        }

        const companyId = created.companyId;

        // Persist embedding provider credentials into the encrypted table.
        // Empty/null values are skipped so we never write empty ciphertext.
        const credentialsInput: CredentialUpsertInput = {};
        if (embeddingOpenAIApiKey?.trim()) {
            credentialsInput.openAIApiKey = embeddingOpenAIApiKey.trim();
        }
        if (openAIBaseUrl) {
            credentialsInput.openAIBaseUrl = openAIBaseUrl;
        }
        if (embeddingHuggingFaceApiKey?.trim()) {
            credentialsInput.huggingFaceApiKey = embeddingHuggingFaceApiKey.trim();
        }
        if (embeddingOllamaBaseUrl?.trim()) {
            credentialsInput.ollamaBaseUrl = embeddingOllamaBaseUrl.trim();
        }
        if (embeddingOllamaModel?.trim()) {
            credentialsInput.ollamaModel = embeddingOllamaModel.trim();
        }

        if (Object.keys(credentialsInput).length > 0) {
            try {
                await upsertCompanyCredentials(created.id, credentialsInput);
            } catch (credErr) {
                console.error("Failed to persist embedding credentials during signup:", credErr);
                // Fatal — the company row is already created; bubble up so
                // the caller sees the failure and can retry with valid input.
                return handleApiError(credErr, request);
            }
        }

        // Always create the account so usage is recorded from the first
        // document. ensureTokenAccount applies the signup grant only where a
        // balance is enforced — on a self-hosted instance nothing enforces it
        // and nothing can top it up, so a notional 10M would be a number
        // nobody reads.
        await ensureTokenAccount(companyId);

        const response = createSuccessResponse({ userId, role: "owner" }, t("companyCreated"));
        // Onboarding comes next and must open the workspace just made, not an
        // existing member's older default.
        setActiveWorkspaceCookie(response, companyId);
        return response;
    } catch (error: unknown) {
        console.error("Error during employer company signup:", error);
        if (error instanceof Error) {
            console.error("Error message:", error.message);
            console.error("Error stack:", error.stack);
        }
        return handleApiError(error, request);
    }
}
