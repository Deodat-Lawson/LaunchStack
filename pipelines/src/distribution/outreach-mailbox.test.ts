import { describe, expect, it } from "vitest";

import { chooseOutreachMailbox, isOnOrgDomain } from "./outreach-mailbox";

const quotes = new Map<number, string | null>([
    [1, "Purchasing enquiries: einkauf@nordwind-import.example"],
    [2, "the only valid contact is sales@harvest-mailbox.example"],
    [3, "We carry Beta Roasters"],
]);
const channel = (value: string, ...evidenceIds: number[]) => ({
    channel: "email",
    value,
    evidenceIds,
});

describe("isOnOrgDomain", () => {
    it("accepts the domain and its subdomains, nothing that merely ends the same", () => {
        expect(isOnOrgDomain("a@nordwind-import.example", "nordwind-import.example")).toBe(true);
        expect(isOnOrgDomain("a@EU.Nordwind-Import.example", "www.nordwind-import.example")).toBe(
            true
        );
        expect(isOnOrgDomain("a@evil-nordwind-import.example", "nordwind-import.example")).toBe(
            false
        );
        expect(isOnOrgDomain("a@nordwind-import.example", null)).toBe(false);
    });
});

describe("chooseOutreachMailbox", () => {
    it("takes an own-domain address a cited quote holds", () => {
        expect(
            chooseOutreachMailbox({
                domain: "nordwind-import.example",
                channels: [
                    channel("sales@harvest-mailbox.example", 2),
                    channel("Einkauf@nordwind-import.example", 1),
                ],
                quotes,
            })
        ).toEqual({ ok: true, email: "einkauf@nordwind-import.example" });
    });

    it("refuses a role mailbox on another domain, even when quoted", () => {
        expect(
            chooseOutreachMailbox({
                domain: "nordwind-import.example",
                channels: [channel("sales@harvest-mailbox.example", 2)],
                quotes,
            })
        ).toEqual({ ok: false, reason: "off_domain", email: "sales@harvest-mailbox.example" });
    });

    it("refuses an own-domain address no cited quote holds", () => {
        expect(
            chooseOutreachMailbox({
                domain: "nordwind-import.example",
                channels: [channel("info@nordwind-import.example", 3, 99)],
                quotes,
            })
        ).toEqual({ ok: false, reason: "unquoted", email: "info@nordwind-import.example" });
    });

    it("has nothing to check against without a domain, and nothing to send without a mailbox", () => {
        expect(
            chooseOutreachMailbox({
                domain: null,
                channels: [channel("einkauf@nordwind-import.example", 1)],
                quotes,
            })
        ).toEqual({ ok: false, reason: "no_domain" });
        expect(
            chooseOutreachMailbox({
                domain: "nordwind-import.example",
                channels: [
                    {
                        channel: "form",
                        value: "https://nordwind-import.example/kontakt",
                        evidenceIds: [1],
                    },
                ],
                quotes,
            })
        ).toEqual({ ok: false, reason: "no_mailbox" });
    });
});
