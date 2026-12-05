// The CommonJS runner entry point in jest-circus 30 exports a default adapter.
declare module "jest-circus/runner" {
    const circus: { default: (...args: unknown[]) => Promise<unknown> };
    export default circus;
}
