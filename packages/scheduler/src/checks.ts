/**
 * Checks on what callers hand the service, shared by jobs and runs.
 *
 * A value that could never name a row is refused here, by name, instead of
 * reaching the database and coming back as the driver's error — which is the
 * statement and its parameters, and tells a caller nothing it can act on.
 */
import { ValidationError } from "@launchstack/runtime";

export function invalid(message: string, field: string): never {
    throw new ValidationError(message, { field });
}

/** The largest value a Postgres bigint holds: no workspace's id is larger. */
const MAX_BIGINT = 9_223_372_036_854_775_807n;

export function assertCompanyId(companyId: unknown): bigint {
    if (typeof companyId !== "bigint" || companyId <= 0n || companyId > MAX_BIGINT) {
        // Past the largest bigint it could name no row, and would reach the
        // database only to be refused there in the driver's words.
        invalid("companyId must be a positive bigint", "companyId");
    }
    return companyId;
}

/**
 * A row's id, or a place in a listing: a whole number. One that names no row
 * is not an error here; the caller is told the row was not found.
 */
export function assertRowId(value: unknown, field: string): number {
    if (typeof value !== "number" || !Number.isSafeInteger(value)) {
        invalid(`${field} must be a whole number`, field);
    }
    return value;
}
