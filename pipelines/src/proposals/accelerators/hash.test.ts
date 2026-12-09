import { describe, expect, it } from "vitest";

import type { OrgProfile } from "../types";
import { hashProfile, hashValue } from "./hash";

describe("canonical JSON hashing", () => {
    it("ignores object key insertion order but preserves ordered arrays and changed values", () => {
        expect(hashValue({ b: { z: 1, a: 2 }, a: [1, 2] })).toBe(
            hashValue({ a: [1, 2], b: { a: 2, z: 1 } })
        );
        expect(hashValue({ a: [1, 2] })).not.toBe(hashValue({ a: [2, 1] }));
        expect(hashValue({ a: 1 })).toMatch(/^[a-f0-9]{64}$/);
    });

    it("keeps a profile's hash when only builtAt moves, and changes it when content does", () => {
        const profile = {
            name: "Riverbend",
            summary: "Literacy programs",
            builtAt: "2026-12-01T00:00:00.000Z",
        } as unknown as OrgProfile;
        const rebuilt = { ...profile, builtAt: "2026-12-08T00:00:00.000Z" } as OrgProfile;
        const edited = { ...profile, summary: "Literacy and numeracy programs" } as OrgProfile;
        expect(hashProfile(rebuilt)).toBe(hashProfile(profile));
        expect(hashProfile(edited)).not.toBe(hashProfile(profile));
        expect(hashProfile(profile)).toBe(
            hashValue({ name: "Riverbend", summary: "Literacy programs" })
        );
    });
});
