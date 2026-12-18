import { createHash, type KeyObject, verify } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Transform, type Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const magic = Buffer.from("MRNODE01", "ascii");
const agePrefix = Buffer.from("age-encryption.org/v1\n", "ascii");
const signatureContext = Buffer.from("MRNODE-DB-BACKUP/v1\0", "ascii");
const signatureBytes = 64;
export const DATABASE_BACKUP_ENVELOPE_HEADER_BYTES = magic.length + signatureBytes;
export const MAX_DATABASE_BACKUP_UPLOAD_BYTES = 256 * 1024 * 1024;
const probeBytes = DATABASE_BACKUP_ENVELOPE_HEADER_BYTES + agePrefix.length;

type BackupUploadErrorCode = "invalid_backup" | "backup_too_large";
export class BackupUploadError extends Error {
  readonly code: BackupUploadErrorCode;

  constructor(code: BackupUploadErrorCode) {
    super(code);
    this.code = code;
    this.name = "BackupUploadError";
  }
}

export type VerifiedEncryptedBackup = Readonly<{
  /** A private server-side path, never send it to the uploader. */
  path: string;
  bytes: number;
  ciphertextSha256: string;
  status: "verified_encrypted_envelope";
  /** Always call after transferring the staged file to its next authorized destination. */
  release: () => Promise<void>;
}>;

/**
 * Stage only a complete signed encrypted envelope. The signing key is pinned by the
 * operator, never taken from the upload. No identity file, plaintext, archive parser,
 * shell or database is involved. Success says nothing about decryptability or restore.
 * The caller supplies an already authorized binary upload, not multipart metadata.
 */
export async function stageVerifiedDatabaseBackup(
  source: Readable,
  options: {
    trustedSigner: KeyObject;
    maxBytes?: number;
    signal?: AbortSignal;
    stagingRoot?: string;
  },
): Promise<VerifiedEncryptedBackup> {
  const { trustedSigner, maxBytes = MAX_DATABASE_BACKUP_UPLOAD_BYTES } = options;
  if (trustedSigner?.type !== "public" || trustedSigner.asymmetricKeyType !== "ed25519") {
    throw new Error("Backup verification requires a configured Ed25519 public key");
  }
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= probeBytes || maxBytes > MAX_DATABASE_BACKUP_UPLOAD_BYTES) {
    throw new Error("Invalid backup upload limit");
  }

  const directory = await mkdtemp(join(options.stagingRoot ?? tmpdir(), "mrnode-backup-upload-"));
  const path = join(directory, "backup.mrnode");
  const release = () => rm(directory, { recursive: true, force: true });
  const prefix = Buffer.alloc(probeBytes);
  const digest = createHash("sha256");
  let bytes = 0;
  const guard = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      if (chunk.length > maxBytes - bytes) {
        callback(new BackupUploadError("backup_too_large"));
        return;
      }
      if (bytes < prefix.length) chunk.copy(prefix, bytes, 0, prefix.length - bytes);
      const nextBytes = bytes + chunk.length;
      if (bytes < prefix.length && nextBytes >= prefix.length
          && (!prefix.subarray(0, magic.length).equals(magic)
            || !prefix.subarray(DATABASE_BACKUP_ENVELOPE_HEADER_BYTES).equals(agePrefix))) {
        callback(new BackupUploadError("invalid_backup"));
        return;
      }
      if (nextBytes > DATABASE_BACKUP_ENVELOPE_HEADER_BYTES) {
        digest.update(chunk.subarray(Math.max(0, DATABASE_BACKUP_ENVELOPE_HEADER_BYTES - bytes)));
      }
      bytes = nextBytes;
      callback(null, chunk);
    },
  });

  try {
    const deadline = AbortSignal.timeout(120_000);
    const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
    await pipeline(source, guard, createWriteStream(path, { flags: "wx", mode: 0o600 }), { signal });
    if (bytes <= probeBytes) throw new BackupUploadError("invalid_backup");
    const hash = digest.digest();
    const signature = prefix.subarray(magic.length, DATABASE_BACKUP_ENVELOPE_HEADER_BYTES);
    if (!verify(null, Buffer.concat([signatureContext, hash]), trustedSigner, signature)) {
      throw new BackupUploadError("invalid_backup");
    }
    return { path, bytes, ciphertextSha256: hash.toString("hex"), status: "verified_encrypted_envelope", release };
  } catch (error) {
    await release();
    throw error;
  }
}
