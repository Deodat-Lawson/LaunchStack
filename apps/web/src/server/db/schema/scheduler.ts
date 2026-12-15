/**
 * The scheduler's tables are defined by the brick that queries them
 * (@launchstack/scheduler/schema). This re-export puts them in the product
 * schema, so the product drizzle config (which globs this folder) generates
 * and checks their migrations.
 */
export * from "@launchstack/scheduler/schema";
