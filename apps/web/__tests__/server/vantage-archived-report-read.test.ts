jest.mock("~/server/beta-apps", () => ({ requireBetaAppContext: jest.fn() }));
jest.mock("~/server/vantage/weekly-review-service", () => ({ weeklyReviewServices: jest.fn() }));

import {
    CiphertextAuthenticationError,
    CiphertextDecodeError,
    configureSecretBox,
    encryptSecret,
    MissingSecretsKeyError,
} from "@launchstack/store/crypto";
import { GET } from "~/app/api/vantage/reviews/[id]/route";
import { requireBetaAppContext } from "~/server/beta-apps";
import { createWeeklyReviewRepository } from "~/server/vantage/weekly-review-repository";
import { weeklyReviewServices } from "~/server/vantage/weekly-review-service";
import { WeeklyReviewConflict, type WeeklyReviewQuery } from "~/server/vantage/weekly-review-types";
import { makeWorkspaceContext } from "../helpers/workspace-context";

const actor = { companyId: "1", userId: "archived-owner" };
const id = "00000000-0000-4000-8000-000000000001";
const context = "vantage-report:1:" + actor.userId + ":" + id;
const key = Buffer.alloc(32, 42).toString("base64");
const otherKey = Buffer.alloc(32, 43).toString("base64");

function fixture() {
    const payload = {
        schema: "vantage-weekly-review/v2.1",
        id,
        companyId: actor.companyId,
        ownerId: actor.userId,
        report: { topics: [{ id: "saved-topic", title: "Saved review" }] },
        evidence: { schemaVersion: "vantage-admission/v1" },
    };
    const row = {
        id,
        status: "accepted",
        retrieval_mode: "legacy",
        schema_version: payload.schema,
        review_version: 1,
        dependencies: [],
        ciphertext: encryptSecret(JSON.stringify(payload), context).ciphertext,
    };
    const queries: string[] = [];
    const query: WeeklyReviewQuery = async (text, parameters = []) => {
        queries.push(text);
        if (text.startsWith("SELECT * FROM pdr_ai_v2_vantage_weekly_review_runs"))
            return parameters[0] === id &&
                parameters[1] === actor.companyId &&
                parameters[2] === actor.userId
                ? [row]
                : [];
        return [];
    };
    const authority = jest.fn(async () => undefined);
    const repository = createWeeklyReviewRepository(
        { transaction: work => work(query) },
        authority
    );
    jest.mocked(weeklyReviewServices).mockReturnValue({ repository } as never);
    return { row, payload, queries, repository, authority };
}
const get = () =>
    GET(new Request("http://localhost/api/vantage/reviews/" + id), {
        params: Promise.resolve({ id }),
    });

beforeEach(() => {
    jest.clearAllMocks();
    configureSecretBox({ key });
    jest.mocked(requireBetaAppContext).mockResolvedValue({
        success: true,
        data: makeWorkspaceContext({
            companyId: 1n,
            authUserId: actor.userId,
            role: "member",
        }),
    });
});
afterEach(() => {
    configureSecretBox({ key: undefined });
    jest.restoreAllMocks();
});

it("returns regeneration-required for an authenticated owner when the archived envelope cannot authenticate", async () => {
    const f = fixture();
    configureSecretBox({ key: otherKey });
    const error = await f.repository.get(actor, id).catch(error => error);
    expect(error).toMatchObject({ code: "source_snapshot_regeneration_required", status: 409 });
    expect(error).toBeInstanceOf(WeeklyReviewConflict);
    const response = await get();
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "source_snapshot_regeneration_required" });
    expect(f.authority).toHaveBeenCalledTimes(2);
    expect(f.queries.every(text => text.startsWith("SELECT ") || text.startsWith("SET "))).toBe(
        true
    );
});

it("keeps a saved report readable when its bound key and authority are valid", async () => {
    const f = fixture();
    const response = await get();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ id, report: f.payload.report });
});

it("checks ownership and live authority before attempting an unreadable envelope", async () => {
    const f = fixture();
    configureSecretBox({ key: otherKey });
    await expect(f.repository.get({ ...actor, userId: "colleague" }, id)).rejects.toMatchObject({
        code: "review_not_found",
        status: 404,
    });
    jest.mocked(requireBetaAppContext).mockResolvedValueOnce({
        success: true,
        data: makeWorkspaceContext({ companyId: 1n, authUserId: "colleague", role: "member" }),
    });
    const colleagueResponse = await get();
    expect(colleagueResponse.status).toBe(404);
    expect(await colleagueResponse.json()).toEqual({ error: "review_not_found" });
    expect(f.authority).not.toHaveBeenCalled();
    f.authority.mockRejectedValueOnce(new WeeklyReviewConflict("source_access_denied", 403));
    await expect(f.repository.get(actor, id)).rejects.toMatchObject({
        code: "source_access_denied",
        status: 403,
    });
});

it.each([
    ["missing key", MissingSecretsKeyError, () => configureSecretBox({ key: undefined })],
    ["invalid key", CiphertextDecodeError, () => configureSecretBox({ key: "invalid-key" })],
    [
        "unknown key version",
        CiphertextDecodeError,
        (row: { ciphertext: string }) => {
            const bytes = Buffer.from(row.ciphertext, "base64");
            bytes[0] = 2;
            row.ciphertext = bytes.toString("base64");
        },
    ],
    [
        "short envelope",
        CiphertextDecodeError,
        (row: { ciphertext: string }) => {
            row.ciphertext = "short";
        },
    ],
])("retains the operational response for %s", async (_label, type, change) => {
    const f = fixture();
    change(f.row);
    const error = await f.repository.get(actor, id).catch(error => error);
    expect(error).toBeInstanceOf(type);
    expect(error).not.toBeInstanceOf(CiphertextAuthenticationError);
    jest.spyOn(console, "error").mockImplementation(() => {});
    const response = await get();
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "review_unavailable" });
});

it("does not relabel a database failure or an authenticated malformed payload as an obsolete snapshot", async () => {
    const f = fixture();
    f.row.ciphertext = encryptSecret('{"schema":"legacy-malformed"}', context).ciphertext;
    await expect(f.repository.get(actor, id)).rejects.not.toBeInstanceOf(WeeklyReviewConflict);
    const databaseFailure = new Error("database offline");
    f.authority.mockRejectedValueOnce(databaseFailure);
    await expect(f.repository.get(actor, id)).rejects.toBe(databaseFailure);
});
