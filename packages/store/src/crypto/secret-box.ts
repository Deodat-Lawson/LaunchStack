import { createCipheriv, createDecipheriv, randomBytes, timingSafeEqual } from "node:crypto";

import { createSlot } from "@launchstack/runtime";

/**
 * The master key (base64-encoded 32-byte random value) is injected by the
 * host at startup via configureSecretBox() — apps/web/src/server/engine.ts
 * registers it from EMBEDDING_SECRETS_KEY. The slot is authoritative: this
 * module never reads process.env (ADR-002); an unconfigured slot surfaces
 * as MissingSecretsKeyError at the first encrypt/decrypt.
 */

// The slot stores `string | null` so configureSecretBox(undefined) can
// clear a previously-registered key (matches the prior `_keyBase64 = ... ?? null`
// behavior used by tests).
const keySlot = createSlot<string | null>("crypto/keyBase64");
const ringSlot = createSlot<{ version: number; keys: Record<number, string> }>("crypto/keyring");

export interface SecretBoxConfig {
    /** EMBEDDING_SECRETS_KEY — base64-encoded 32-byte random value. */
    key: string | undefined;
    currentVersion?: number;
    previousKeys?: Record<number, string>;
}

export function configureSecretBox(config: SecretBoxConfig): void {
    const version = config.currentVersion ?? 1;
    if (!Number.isInteger(version) || version < 1 || version > 255)
        throw new Error("Invalid encryption key version");
    keySlot.set(config.key ?? null);
    ringSlot.set({
        version,
        keys: { ...config.previousKeys, ...(config.key ? { [version]: config.key } : {}) },
    });
}

/**
 * AES-256-GCM envelope encryption for short secrets (API keys) stored in the
 * database. The output format is a single base64 string so it round-trips
 * cleanly through Postgres `text` columns without bytea handling.
 *
 * Layout of the binary payload (before base64):
 *   byte 0      : key version (1-255)
 *   bytes 1-12  : 12-byte random IV (nonce)
 *   bytes 13-28 : 16-byte GCM auth tag
 *   bytes 29+   : ciphertext
 *
 * Rotation uses currentVersion for new ciphertext and previousKeys to read
 * retained versions. Omitted context preserves the original no-AAD format.
 */

const CURRENT_KEY_VERSION = 1;
const IV_LENGTH = 12;
const TAG_LENGTH = 16;
const KEY_LENGTH = 32;

export class MissingSecretsKeyError extends Error {
    constructor() {
        super(
            "EMBEDDING_SECRETS_KEY is not configured. Required to encrypt per-company provider API keys. Generate with: node -e \"console.log(require('crypto').randomBytes(32).toString('base64'))\""
        );
        this.name = "MissingSecretsKeyError";
    }
}

export class CiphertextDecodeError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "CiphertextDecodeError";
    }
}

/** A complete envelope could not authenticate with the resolved key and context. */
export class CiphertextAuthenticationError extends CiphertextDecodeError {
    constructor() {
        super("Ciphertext authentication failed");
        this.name = "CiphertextAuthenticationError";
    }
}

function resolveKey(version: number): Buffer {
    const ring = ringSlot.get();
    const raw = ring?.keys[version] ?? (version === CURRENT_KEY_VERSION ? keySlot.get() : null);
    if (!raw) {
        if (version !== (ring?.version ?? CURRENT_KEY_VERSION)) {
            throw new CiphertextDecodeError(`Unknown encryption key version ${version}`);
        }
        throw new MissingSecretsKeyError();
    }
    const key = Buffer.from(raw, "base64");
    if (key.length !== KEY_LENGTH) {
        throw new CiphertextDecodeError(
            `EMBEDDING_SECRETS_KEY must decode to ${KEY_LENGTH} bytes (got ${key.length}). Ensure it is a base64-encoded 32-byte random value.`
        );
    }
    return key;
}

/**
 * Encrypt a short secret. Returns the encoded ciphertext plus the key version
 * that was used — callers should persist both so future key rotations can
 * find the right key to decrypt each row.
 */
export function encryptSecret(
    plaintext: string,
    context?: string
): {
    ciphertext: string;
    keyVersion: number;
} {
    if (plaintext.length === 0) {
        throw new Error("Refusing to encrypt empty plaintext");
    }
    const version = ringSlot.get()?.version ?? CURRENT_KEY_VERSION;
    const key = resolveKey(version);
    const iv = randomBytes(IV_LENGTH);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    if (context !== undefined) cipher.setAAD(Buffer.from(context, "utf8"));
    const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();
    const payload = Buffer.concat([Buffer.from([version]), iv, tag, encrypted]);
    return {
        ciphertext: payload.toString("base64"),
        keyVersion: version,
    };
}

/**
 * Decrypt a secret produced by `encryptSecret`. Throws if the payload is
 * malformed, the auth tag doesn't verify, or the key version is unknown.
 */
export function decryptSecret(ciphertext: string, context?: string): string {
    const payload = Buffer.from(ciphertext, "base64");
    if (payload.length < 1 + IV_LENGTH + TAG_LENGTH + 1) {
        throw new CiphertextDecodeError("Ciphertext payload is too short");
    }
    const version = payload[0]!;
    const iv = payload.subarray(1, 1 + IV_LENGTH);
    const tag = payload.subarray(1 + IV_LENGTH, 1 + IV_LENGTH + TAG_LENGTH);
    const body = payload.subarray(1 + IV_LENGTH + TAG_LENGTH);
    const key = resolveKey(version);
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    if (context !== undefined) decipher.setAAD(Buffer.from(context, "utf8"));
    try {
        const decrypted = Buffer.concat([decipher.update(body), decipher.final()]);
        return decrypted.toString("utf8");
    } catch {
        throw new CiphertextAuthenticationError();
    }
}

/**
 * Convenience helper: decrypts and then constant-time compares with a known
 * value. Not currently used by the embedding path but handy for webhook
 * signature checks etc. Included here so all crypto lives in one module.
 */
export function timingSafeStringEqual(a: string, b: string): boolean {
    const aBuf = Buffer.from(a);
    const bBuf = Buffer.from(b);
    if (aBuf.length !== bBuf.length) return false;
    return timingSafeEqual(aBuf, bBuf);
}
