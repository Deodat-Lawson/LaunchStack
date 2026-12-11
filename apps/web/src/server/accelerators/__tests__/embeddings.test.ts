/**
 * Regression test for the December 2026 durability review, finding A11: the
 * Core profile is embedded once per company and profile text, however many
 * readers (a run's parallel batches, the Similar page) ask for it at once.
 */
const mockStored = new Map<string, number[]>();
const mockGet = jest.fn(async (companyId: bigint, hash: string, model: string) => {
    await new Promise(resolve => setTimeout(resolve, 5));
    return mockStored.get(`${companyId}:${hash}:${model}`) ?? null;
});
const mockSave = jest.fn(
    async (companyId: bigint, hash: string, model: string, vector: number[]) => {
        mockStored.set(`${companyId}:${hash}:${model}`, vector);
    }
);
jest.mock("@launchstack/pipelines/accelerators/db", () => ({
    getProfileEmbedding: (...args: [bigint, string, string]) => mockGet(...args),
    saveProfileEmbedding: (...args: [bigint, string, string, number[]]) => mockSave(...args),
}));
const mockEmbed = jest.fn(async (texts: string[]) => {
    await new Promise(resolve => setTimeout(resolve, 20));
    return { embeddings: texts.map(text => [text.length, 1, 2]) };
});
jest.mock("@launchstack/llm/embeddings", () => ({
    generateEmbeddings: (texts: string[]) => mockEmbed(texts),
}));
jest.mock("~/server/notes/embedding-config", () => ({
    EMBEDDING_DIM: 1536,
    resolveEmbeddingConfig: () => ({
        apiKey: "test",
        baseURL: "https://embeddings.test/v1",
        model: "embedding-fixture",
    }),
}));

import { profileVector } from "~/server/accelerators/embeddings";

beforeEach(() => {
    jest.clearAllMocks();
    mockStored.clear();
});

describe("profileVector", () => {
    it("pays once when a run's batches and a page ask for the same profile together", async () => {
        const vectors = await Promise.all(
            Array.from({ length: 6 }, () => profileVector(7n, "We build software."))
        );
        expect(mockEmbed).toHaveBeenCalledTimes(1);
        expect(mockSave).toHaveBeenCalledTimes(1);
        expect(new Set(vectors.map(vector => JSON.stringify(vector))).size).toBe(1);
    });

    it("reads the stored vector afterwards, and embeds again only when the profile changes", async () => {
        await profileVector(7n, "We build software.");
        await profileVector(7n, "We build software.");
        expect(mockEmbed).toHaveBeenCalledTimes(1);
        await profileVector(7n, "We build hardware now.");
        expect(mockEmbed).toHaveBeenCalledTimes(2);
    });

    it("keeps companies apart, and lets a failed embedding be tried again", async () => {
        await Promise.all([profileVector(7n, "Same text."), profileVector(8n, "Same text.")]);
        expect(mockEmbed).toHaveBeenCalledTimes(2);
        mockEmbed.mockRejectedValueOnce(new Error("endpoint down"));
        await expect(profileVector(9n, "Third.")).rejects.toThrow("endpoint down");
        await expect(profileVector(9n, "Third.")).resolves.toEqual([6, 1, 2]);
    });
});
