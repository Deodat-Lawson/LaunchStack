/** Whether an id can be used to look up a Program in the catalogue. */
export function isProgramId(id: string): boolean {
    return id.length <= 64 && !id.includes("\u0000");
}
