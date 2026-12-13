import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ getDb: vi.fn() }));
vi.mock("@launchstack/store/client", () => ({ getDb: mocks.getDb }));

import { listCatalogueByIds, listCatalogueNamesByIds, listProgramIntelligenceByIds } from "./db";

describe("by-id catalogue reads", () => {
    beforeEach(() => mocks.getDb.mockReset());

    it("answer an empty id list without touching the database", async () => {
        expect(await listCatalogueByIds([])).toEqual([]);
        expect(await listProgramIntelligenceByIds([])).toEqual([]);
        expect(await listCatalogueNamesByIds([])).toEqual([]);
        expect(mocks.getDb).not.toHaveBeenCalled();
    });
});
