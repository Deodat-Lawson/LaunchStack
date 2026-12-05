/** Close a real Engine lazily initialized by a route test after its fixture cleanup. */
export async function closeTestEngine(): Promise<void> {
    const holder = globalThis as unknown as {
        __launchstackEngine?: { engine: { close(): Promise<void> } };
    };
    await holder.__launchstackEngine?.engine.close();
}
