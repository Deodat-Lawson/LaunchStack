jest.mock("~/server/db", () => ({ db: { transaction: jest.fn() } }));
jest.mock("~/lib/require-workspace-context", () => ({ resolveMemberContext: jest.fn() }));
import { db } from "~/server/db";
import { resolveMemberContext } from "~/lib/require-workspace-context";
import { withDocumentRead } from "~/server/workspace/document-read";
import { makeWorkspaceContext } from "../../helpers/workspace-context";

const expected = { authUserId: "reader", companyId: 1n };
const context = makeWorkspaceContext({ ...expected, userPk: 1n, role: "member" });
const read = jest.fn(async () => "historical bytes");
const execute = jest.fn().mockResolvedValue([]);
const where = jest.fn();
const tx = {
    execute,
    select: () => ({ from: () => ({ where }) }),
};
beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(db.transaction).mockImplementation(async work => work(tx as never));
    jest.mocked(resolveMemberContext).mockResolvedValue(context);
    where.mockResolvedValue([{ id: 7, category: "Finance" }]);
});
test("history resolves membership on its read transaction after locking source and permissions", async () => {
    jest.mocked(resolveMemberContext).mockImplementation(async (_user, _company, executor) => {
        expect(executor).toBe(tx);
        expect(execute).toHaveBeenCalledTimes(6);
        return context;
    });
    expect(await withDocumentRead(expected, 7, read)).toBe("historical bytes");
    expect(read).toHaveBeenCalledWith(tx, { id: 7, category: "Finance" });
});
test.each(["document moved out of scope", "folder permission removed"])(
    "history refuses when the live scope query excludes the document (%s)",
    async () => {
        where.mockResolvedValue([]);
        expect(await withDocumentRead(expected, 7, read)).toBeNull();
        expect(read).not.toHaveBeenCalled();
    }
);
test("history refuses a revoked membership", async () => {
    jest.mocked(resolveMemberContext).mockResolvedValue(null);
    expect(await withDocumentRead(expected, 7, read)).toBeNull();
    expect(where).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
});
test("history refuses a removed read capability", async () => {
    jest.mocked(resolveMemberContext).mockResolvedValue({ ...context, can: () => false });
    expect(await withDocumentRead(expected, 7, read)).toBeNull();
    expect(read).not.toHaveBeenCalled();
});
