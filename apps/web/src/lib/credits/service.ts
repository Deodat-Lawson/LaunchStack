/**
 * Core token service — check, debit, grant, and query token balances.
 * All tokens are scoped per-company.
 */

import { eq, sql, and, gte, lte, desc } from "drizzle-orm";
import type { DbClient } from "@launchstack/store/client";
import { db } from "~/server/db";
import { tokenAccounts, tokenTransactions, tokenUsageDaily, tokenGrants } from "~/server/db/schema";
import type { TokenService } from "./costs";
// The env-backed helper, not the engine-slot one in @launchstack/core/credits:
// ensureTokenAccount can run before createEngine has populated that slot.
import { isMeteringEnforced } from "~/server/deployment";

/** Either the app client or the transaction that owns the metered operation. */
export type CreditsExecutor = Pick<DbClient, "select" | "insert" | "update">;

// ── Balance ─────────────────────────────────────────────────────────

export async function getBalance(
    companyId: bigint,
    executor: CreditsExecutor = db
): Promise<number> {
    const [account] = await executor
        .select({ balance: tokenAccounts.balanceTokens })
        .from(tokenAccounts)
        .where(eq(tokenAccounts.companyId, companyId));
    return account?.balance ?? 0;
}

/**
 * Ensure a company has a token account, auto-provisioning with the
 * signup bonus if one doesn't exist yet (handles pre-existing companies).
 *
 * The signup bonus is cloud-only policy. On a self-hosted deployment the
 * account still gets created — usage is recorded — but seeding it with a
 * notional grant would be theatre: nothing enforces the balance and nothing
 * can top it up.
 */
export async function ensureTokenAccount(
    companyId: bigint,
    executor: CreditsExecutor = db
): Promise<number> {
    const balance = await getBalance(companyId, executor);
    if (balance > 0) return balance;

    // Check if account exists with zero balance vs doesn't exist at all
    const [account] = await executor
        .select({ id: tokenAccounts.id })
        .from(tokenAccounts)
        .where(eq(tokenAccounts.companyId, companyId));

    if (account) return 0; // Account exists, genuinely zero balance

    if (!isMeteringEnforced()) {
        // Recording only: open the account at zero. Deliberately not routed
        // through initTokenAccount — that logs a grant row and a
        // "signup_bonus: +0 tokens" transaction, which is ledger noise for a
        // grant that did not happen. onConflictDoNothing covers the race with
        // a concurrent debit doing the same thing.
        await executor
            .insert(tokenAccounts)
            .values({ companyId, balanceTokens: 0 })
            .onConflictDoNothing({ target: tokenAccounts.companyId });
        return 0;
    }

    const { TOKEN_SIGNUP_BONUS } = await import("./costs");
    const { balance: newBalance } = await initTokenAccount(companyId, TOKEN_SIGNUP_BONUS, executor);
    console.log(
        `[Tokens] Auto-provisioned ${TOKEN_SIGNUP_BONUS.toLocaleString()} tokens for company ${companyId}`
    );
    return newBalance;
}

export async function hasTokens(companyId: bigint, amount: number): Promise<boolean> {
    const balance = await ensureTokenAccount(companyId);
    return balance >= amount;
}

// ── Debit ───────────────────────────────────────────────────────────

export interface DebitOptions {
    companyId: bigint;
    amount: number;
    service: TokenService;
    description: string;
    referenceId?: string;
    metadata?: Record<string, unknown>;
    /**
     * Let the balance go negative instead of refusing the debit.
     *
     * Defaults to the deployment's own policy — negative allowed unless this
     * deployment enforces balances — so callers do not have to know about
     * metering modes to record usage correctly. Pass it explicitly only to
     * override that.
     *
     * Without it the guarded UPDATE below stops matching the moment the
     * notional balance runs out, and the instance silently stops recording,
     * which is the opposite of what "record" mode is for. With it,
     * balanceTokens simply reads as net usage and lifetimeTokensUsed climbs.
     */
    allowNegative?: boolean;
}

/**
 * Atomically debit tokens from a company's account.
 * Returns the new balance, or null if insufficient tokens.
 */
export async function debitTokens(
    opts: DebitOptions,
    executor: CreditsExecutor = db
): Promise<{ newBalance: number } | null> {
    if (opts.amount <= 0) return { newBalance: await getBalance(opts.companyId, executor) };

    // Default to this deployment's policy. Every caller that merely wants to
    // record usage — the credits port, and the chat route, which debits
    // directly — then behaves correctly without repeating the mode check.
    const allowNegative = opts.allowNegative ?? !isMeteringEnforced();

    const set = {
        balanceTokens: sql`${tokenAccounts.balanceTokens} - ${opts.amount}`,
        lifetimeTokensUsed: sql`${tokenAccounts.lifetimeTokensUsed} + ${opts.amount}`,
    };

    // Enforced balances keep the gte guard, so concurrent debits cannot
    // overdraw. Recording deliberately uses a separate, unguarded branch.
    const runUpdate = () =>
        allowNegative
            ? executor
                  .update(tokenAccounts)
                  .set(set)
                  .where(eq(tokenAccounts.companyId, opts.companyId))
                  .returning({ newBalance: tokenAccounts.balanceTokens })
            : executor
                  .update(tokenAccounts)
                  .set(set)
                  .where(
                      and(
                          eq(tokenAccounts.companyId, opts.companyId),
                          gte(tokenAccounts.balanceTokens, opts.amount)
                      )
                  )
                  .returning({ newBalance: tokenAccounts.balanceTokens });

    let result = await runUpdate();

    if (result.length === 0 && allowNegative) {
        // Recording, and the UPDATE matched nothing. With no balance guard in
        // this branch, the only way that happens is a missing account row —
        // a workspace that predates the ledger, whose row `hasTokens` used to
        // create as a side effect of the balance check we no longer run.
        // Create it and retry once, or this workspace records nothing, ever.
        await ensureTokenAccount(opts.companyId, executor);
        result = await runUpdate();
    }

    if (result.length === 0) {
        return null; // Insufficient tokens, or no account row at all
    }

    const newBalance = result[0]!.newBalance;

    // Log transaction
    await executor.insert(tokenTransactions).values({
        companyId: opts.companyId,
        type: "debit",
        amount: -opts.amount,
        balanceAfter: newBalance,
        description: opts.description,
        service: opts.service,
        referenceId: opts.referenceId ?? null,
        metadata: opts.metadata ?? null,
    });

    // Update daily aggregation (upsert)
    const today = new Date().toISOString().slice(0, 10);
    await executor
        .insert(tokenUsageDaily)
        .values({
            companyId: opts.companyId,
            date: today,
            service: opts.service,
            operationCount: 1,
            tokensUsed: opts.amount,
        })
        .onConflictDoUpdate({
            target: [tokenUsageDaily.companyId, tokenUsageDaily.date, tokenUsageDaily.service],
            set: {
                operationCount: sql`${tokenUsageDaily.operationCount} + 1`,
                tokensUsed: sql`${tokenUsageDaily.tokensUsed} + ${opts.amount}`,
            },
        });

    return { newBalance };
}

/**
 * Services whose debits are charged at most once per reference: the ledger
 * holds a unique index on (company, service, reference) for these debits
 * (`token_tx_debit_once_unique`), and `debitTokensOnce` relies on it. Add a
 * service here only together with a migration that widens that index.
 */
export const DEBIT_ONCE_SERVICES = ["distribution_research"] as const;
export type DebitOnceService = (typeof DEBIT_ONCE_SERVICES)[number];

/** What a once-only debit did. */
export type DebitOnceOutcome =
    | { status: "charged"; newBalance: number }
    /** This reference was charged before (a retried step); nothing was taken now. */
    | { status: "already_charged"; newBalance: number }
    /** Metering is enforced and the balance cannot cover it; nothing was taken. */
    | { status: "refused" };

/** Thrown inside the debit's transaction to roll its ledger row back. */
class DebitRefused extends Error {}

/**
 * Debits `amount` once per (company, service, reference). A retry with the same
 * reference — a step re-executed after its result was lost — takes nothing
 * and says so, instead of charging again.
 *
 * The ledger row goes in first, in one transaction with the balance change:
 * the unique index makes a concurrent or repeated insert of the same reference
 * a no-op (ON CONFLICT DO NOTHING), and a balance that cannot cover the debit
 * rolls the row back.
 */
export async function debitTokensOnce(
    opts: Omit<DebitOptions, "service" | "referenceId"> & {
        service: DebitOnceService;
        referenceId: string;
    }
): Promise<DebitOnceOutcome> {
    if (opts.amount <= 0)
        return { status: "charged", newBalance: await getBalance(opts.companyId) };
    const allowNegative = opts.allowNegative ?? !isMeteringEnforced();
    // A workspace that predates the ledger has no account row yet; the guarded
    // update below would read that as "cannot afford".
    if (allowNegative) await ensureTokenAccount(opts.companyId);

    try {
        return await db.transaction(async tx => {
            const [row] = await tx
                .insert(tokenTransactions)
                .values({
                    companyId: opts.companyId,
                    type: "debit",
                    amount: -opts.amount,
                    // Set below, once the balance has moved.
                    balanceAfter: 0,
                    description: opts.description,
                    service: opts.service,
                    referenceId: opts.referenceId,
                    metadata: opts.metadata ?? null,
                })
                .onConflictDoNothing()
                .returning({ id: tokenTransactions.id });
            if (!row)
                return {
                    status: "already_charged" as const,
                    newBalance: await getBalance(opts.companyId, tx),
                };

            const [account] = await tx
                .update(tokenAccounts)
                .set({
                    balanceTokens: sql`${tokenAccounts.balanceTokens} - ${opts.amount}`,
                    lifetimeTokensUsed: sql`${tokenAccounts.lifetimeTokensUsed} + ${opts.amount}`,
                })
                .where(
                    allowNegative
                        ? eq(tokenAccounts.companyId, opts.companyId)
                        : and(
                              eq(tokenAccounts.companyId, opts.companyId),
                              gte(tokenAccounts.balanceTokens, opts.amount)
                          )
                )
                .returning({ newBalance: tokenAccounts.balanceTokens });
            // Rolls the ledger row back with it.
            if (!account) throw new DebitRefused();

            await tx
                .update(tokenTransactions)
                .set({ balanceAfter: account.newBalance })
                .where(eq(tokenTransactions.id, row.id));
            await tx
                .insert(tokenUsageDaily)
                .values({
                    companyId: opts.companyId,
                    date: new Date().toISOString().slice(0, 10),
                    service: opts.service,
                    operationCount: 1,
                    tokensUsed: opts.amount,
                })
                .onConflictDoUpdate({
                    target: [
                        tokenUsageDaily.companyId,
                        tokenUsageDaily.date,
                        tokenUsageDaily.service,
                    ],
                    set: {
                        operationCount: sql`${tokenUsageDaily.operationCount} + 1`,
                        tokensUsed: sql`${tokenUsageDaily.tokensUsed} + ${opts.amount}`,
                    },
                });
            return { status: "charged" as const, newBalance: account.newBalance };
        });
    } catch (error) {
        if (error instanceof DebitRefused) return { status: "refused" };
        throw error;
    }
}

/**
 * What the ledger says was charged for references starting with `prefix`
 * (a run's id and a colon, for its research). The ledger, not a counter kept
 * beside it, so a repeated or lost step cannot make the two disagree.
 */
export async function debitedForReferencePrefix(
    companyId: bigint,
    service: DebitOnceService,
    prefix: string
): Promise<number> {
    const escaped = prefix.replace(/[\\%_]/g, m => `\\${m}`);
    const [row] = await db
        .select({ total: sql<string | null>`sum(-${tokenTransactions.amount})` })
        .from(tokenTransactions)
        .where(
            and(
                eq(tokenTransactions.companyId, companyId),
                eq(tokenTransactions.type, "debit"),
                eq(tokenTransactions.service, service),
                sql`${tokenTransactions.referenceId} LIKE ${`${escaped}%`}`
            )
        );
    return Number(row?.total ?? 0);
}

// ── Grant ───────────────────────────────────────────────────────────

export interface GrantOptions {
    companyId: bigint;
    amount: number;
    grantType: "signup_bonus" | "monthly_refresh" | "promotional" | "manual";
    grantedBy?: string;
    expiresAt?: Date;
}

/**
 * Grant tokens to a company. Creates the token account if it doesn't exist.
 */
export async function grantTokens(
    opts: GrantOptions,
    executor: CreditsExecutor = db
): Promise<{ newBalance: number }> {
    // Upsert token account
    const result = await executor
        .insert(tokenAccounts)
        .values({
            companyId: opts.companyId,
            balanceTokens: opts.amount,
            lifetimeTokensGranted: opts.amount,
        })
        .onConflictDoUpdate({
            target: [tokenAccounts.companyId],
            set: {
                balanceTokens: sql`${tokenAccounts.balanceTokens} + ${opts.amount}`,
                lifetimeTokensGranted: sql`${tokenAccounts.lifetimeTokensGranted} + ${opts.amount}`,
            },
        })
        .returning({ newBalance: tokenAccounts.balanceTokens });

    const newBalance = result[0]!.newBalance;

    // Log grant record
    await executor.insert(tokenGrants).values({
        companyId: opts.companyId,
        grantType: opts.grantType,
        amount: opts.amount,
        grantedBy: opts.grantedBy ?? "system",
        expiresAt: opts.expiresAt ?? null,
    });

    // Log transaction
    await executor.insert(tokenTransactions).values({
        companyId: opts.companyId,
        type: "grant",
        amount: opts.amount,
        balanceAfter: newBalance,
        description: `${opts.grantType}: +${opts.amount.toLocaleString()} tokens`,
        service: null,
        referenceId: null,
        metadata: { grantType: opts.grantType, grantedBy: opts.grantedBy ?? "system" },
    });

    return { newBalance };
}

// ── Usage History ───────────────────────────────────────────────────

export interface UsageHistoryOptions {
    companyId: bigint;
    startDate?: string;
    endDate?: string;
    limit?: number;
}

export async function getUsageHistory(opts: UsageHistoryOptions) {
    const conditions = [eq(tokenUsageDaily.companyId, opts.companyId)];

    if (opts.startDate) {
        conditions.push(gte(tokenUsageDaily.date, opts.startDate));
    }
    if (opts.endDate) {
        conditions.push(lte(tokenUsageDaily.date, opts.endDate));
    }

    return db
        .select()
        .from(tokenUsageDaily)
        .where(and(...conditions))
        .orderBy(desc(tokenUsageDaily.date))
        .limit(opts.limit ?? 90);
}

export async function getTransactionHistory(companyId: bigint, limit = 50) {
    return db
        .select()
        .from(tokenTransactions)
        .where(eq(tokenTransactions.companyId, companyId))
        .orderBy(desc(tokenTransactions.createdAt))
        .limit(limit);
}

// ── Init (for signup) ───────────────────────────────────────────────

/**
 * Initialize a token account for a new company with a signup bonus.
 */
export async function initTokenAccount(
    companyId: bigint,
    signupBonus: number,
    executor: CreditsExecutor = db
): Promise<{ balance: number }> {
    const { newBalance } = await grantTokens(
        {
            companyId,
            amount: signupBonus,
            grantType: "signup_bonus",
            grantedBy: "system",
        },
        executor
    );
    return { balance: newBalance };
}
