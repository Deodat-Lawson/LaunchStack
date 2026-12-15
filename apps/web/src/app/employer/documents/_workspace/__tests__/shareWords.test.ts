import { createTranslator } from "use-intl";

import { englishMessages } from "~/i18n/messages";

import { joinNames, namesForToast, saveToast, shareOutcome } from "../access/shareWords";

/** The words a share says back, in English. */

const t = createTranslator({ locale: "en", messages: englishMessages, namespace: "team.access" });

describe("joinNames", () => {
    it("joins names as a sentence would", () => {
        expect(joinNames(t, [])).toBe("");
        expect(joinNames(t, ["Ada"])).toBe("Ada");
        expect(joinNames(t, ["Ada", "Ben"])).toBe("Ada and Ben");
        expect(joinNames(t, ["Ada", "Ben", "Cy"])).toBe("Ada, Ben, and Cy");
    });

    it("counts the people it does not name", () => {
        expect(joinNames(t, ["Ada"], 1)).toBe("Ada and 1 other");
        expect(joinNames(t, ["Ada", "Ben"], 3)).toBe("Ada, Ben, and 3 others");
    });
});

describe("namesForToast", () => {
    it("names three at most", () => {
        expect(namesForToast(t, ["A", "B", "C", "D", "E"])).toBe("A, B, C, and 2 others");
    });
});

describe("shareOutcome", () => {
    it("names who was added", () => {
        expect(shareOutcome(t, ["Ada", "Ben"], ["Ada", "Ben"], [])).toEqual({
            kind: "shared",
            text: "Shared with Ada and Ben",
        });
    });

    it("says so when everyone picked had it already", () => {
        expect(shareOutcome(t, ["Ada"], [], [])).toEqual({
            kind: "already",
            text: "Ada already had access",
        });
    });
});

describe("saveToast", () => {
    type G = { principalType: string; principalId: string; principalName: string };
    const ada: G = { principalType: "user", principalId: "1", principalName: "Ada" };
    const ben: G = { principalType: "user", principalId: "2", principalName: "Ben" };
    const open = { kind: "workspace" as const, workspaceName: "Acme" };
    const say = (
        before: { general: "restricted" | "open"; grants: G[] },
        after: { general: "restricted" | "open"; grants: G[] },
        where: Parameters<typeof saveToast>[1]["open"] = open
    ) =>
        saveToast(t, {
            name: "Plan.pdf",
            open: where,
            before,
            after,
            nameOf: g => g.principalName,
        });

    it("names who was added first", () => {
        expect(
            say({ general: "restricted", grants: [ada] }, { general: "open", grants: [ada, ben] })
        ).toBe("Shared “Plan.pdf” with Ben");
    });

    it("then says what General access became", () => {
        expect(say({ general: "restricted", grants: [] }, { general: "open", grants: [] })).toBe(
            "Everyone at Acme can now open “Plan.pdf”"
        );
        expect(
            say(
                { general: "restricted", grants: [] },
                { general: "open", grants: [] },
                { kind: "inherit", folder: "Board" }
            )
        ).toBe("Whoever can open Board can now open “Plan.pdf”");
        expect(say({ general: "open", grants: [] }, { general: "restricted", grants: [] })).toBe(
            "Only the people listed can open “Plan.pdf” now"
        );
    });

    it("then who was taken off", () => {
        expect(
            say(
                { general: "restricted", grants: [ada, ben] },
                { general: "restricted", grants: [ada] }
            )
        ).toBe("Took Ben off “Plan.pdf”");
    });

    it("falls back to the plain saved line for a level change", () => {
        expect(
            say({ general: "restricted", grants: [ada] }, { general: "restricted", grants: [ada] })
        ).toBe(t("share.saved", { name: "Plan.pdf" }));
    });
});
