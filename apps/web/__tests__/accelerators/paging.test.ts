import {
    FIRST_PAGE,
    PAGE_SIZE,
    pageWindow,
    readPaging,
    updatePagingParams,
} from "~/app/employer/tools/accelerators/_lib/paging";

const read = (query: string, total: number) => readPaging(new URLSearchParams(query), total);

describe("readPaging", () => {
    it("starts on the first page alone", () => {
        expect(read("", 249)).toEqual({ start: 1, end: 1, pageCount: 10 });
        expect(PAGE_SIZE).toBe(25);
    });

    it("reads the first page shown and how many follow it", () => {
        expect(read("page=3", 249)).toEqual({ start: 3, end: 3, pageCount: 10 });
        expect(read("page=2&pages=3", 249)).toEqual({ start: 2, end: 4, pageCount: 10 });
    });

    it("clamps pages past the end of a list that shrank", () => {
        expect(read("page=9", 60)).toEqual({ start: 3, end: 3, pageCount: 3 });
        expect(read("page=2&pages=8", 60)).toEqual({ start: 2, end: 3, pageCount: 3 });
        expect(read("page=4", 0)).toEqual({ start: 1, end: 1, pageCount: 1 });
    });

    it("ignores values that are not whole positive numbers", () => {
        for (const bad of ["0", "-2", "1.5", "abc", "", "Infinity"]) {
            expect(read(`page=${bad}&pages=${bad}`, 249)).toEqual({
                start: 1,
                end: 1,
                pageCount: 10,
            });
        }
    });
});

describe("updatePagingParams", () => {
    it("sets values above one and leaves the rest of the query alone", () => {
        const next = updatePagingParams(new URLSearchParams("q=ai"), { page: 3, pages: 2 });
        expect(next.toString()).toBe("q=ai&page=3&pages=2");
    });

    it("drops both values going back to the first page", () => {
        const next = updatePagingParams(new URLSearchParams("q=ai&page=3&pages=2"), FIRST_PAGE);
        expect(next.toString()).toBe("q=ai");
    });

    it("changes only what the patch names", () => {
        const next = updatePagingParams(new URLSearchParams("page=3"), { pages: 2 });
        expect(next.toString()).toBe("page=3&pages=2");
    });
});

describe("pageWindow", () => {
    it("lists every page when there are seven or fewer", () => {
        expect(pageWindow(1, 1)).toEqual([1]);
        expect(pageWindow(1, 0)).toEqual([1]);
        expect(pageWindow(4, 7)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    });

    it("keeps the start whole near the first page", () => {
        expect(pageWindow(1, 10)).toEqual([1, 2, 3, 4, 5, "ellipsis", 10]);
        expect(pageWindow(4, 10)).toEqual([1, 2, 3, 4, 5, "ellipsis", 10]);
    });

    it("shows the neighbours of a page in the middle", () => {
        expect(pageWindow(5, 10)).toEqual([1, "ellipsis", 4, 5, 6, "ellipsis", 10]);
        expect(pageWindow(6, 10)).toEqual([1, "ellipsis", 5, 6, 7, "ellipsis", 10]);
    });

    it("keeps the end whole near the last page", () => {
        expect(pageWindow(7, 10)).toEqual([1, "ellipsis", 6, 7, 8, 9, 10]);
        expect(pageWindow(10, 10)).toEqual([1, "ellipsis", 6, 7, 8, 9, 10]);
    });

    it("clamps a current page outside the list", () => {
        expect(pageWindow(0, 10)).toEqual(pageWindow(1, 10));
        expect(pageWindow(42, 10)).toEqual(pageWindow(10, 10));
    });
});
