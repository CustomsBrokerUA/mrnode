// @vitest-environment node
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { stageVerifiedDatabaseBackup } from "./import";

const signing = generateKeyPairSync("ed25519");
const wrongSigner = generateKeyPairSync("ed25519");
const agePayload = Buffer.concat([
  Buffer.from("age-encryption.org/v1\n"),
  Buffer.alloc(250, 0x75),
]);
function signed(payload = agePayload, key = signing.privateKey) {
  const hash = createHash("sha256").update(payload).digest();
  const message = Buffer.concat([Buffer.from("MRNODE-DB-BACKUP/v1\0"), hash]);
  return Buffer.concat([Buffer.from("MRNODE01"), sign(null, message, key), payload]);
}

describe("encrypted backup staging", () => {
  let stagingRoot: string;
  beforeEach(async () => { stagingRoot = await mkdtemp(join(tmpdir(), "backup-staging-test-")); });
  afterEach(async () => { await rm(stagingRoot, { recursive: true, force: true }); });

  function stage(bytes: Buffer, maxBytes?: number, trustedSigner = signing.publicKey) {
    return stageVerifiedDatabaseBackup(
      Readable.from(Array.from(bytes, (byte) => Buffer.from([byte]))),
      { stagingRoot, trustedSigner, maxBytes },
    );
  }

  it("preserves the exact envelope and reports encrypted signature verification only", async () => {
    const envelope = signed();
    const result = await stage(envelope, envelope.length);
    expect(result.status).toBe("verified_encrypted_envelope");
    expect(result.bytes).toBe(envelope.length);
    expect(result.ciphertextSha256).toBe(createHash("sha256").update(agePayload).digest("hex"));
    expect(await readFile(result.path)).toEqual(envelope);
    expect((await stat(result.path)).mode & 0o777).toBe(0o600);
    await result.release();
    expect(await readdir(stagingRoot)).toEqual([]);
  });

  it.each([
    ["unsigned SQL", Buffer.from("CREATE TABLE something(id integer);" + "x".repeat(256))],
    ["truncated signature", signed().subarray(0, 38)],
    ["truncated payload", signed().subarray(0, -1)],
    ["trailing bytes", Buffer.concat([signed(), Buffer.from([0x11])])],
    ["changed last byte", Buffer.concat([signed().subarray(0, -1), Buffer.from([0x12])])],
    ["wrong signing key", signed(agePayload, wrongSigner.privateKey)],
    ["unknown format", Buffer.concat([Buffer.from("MRNODE00"), signed().subarray(8)])],
    ["signed non-age data", signed(Buffer.alloc(128, 1))],
  ])("rejects %s and deletes temporary bytes", async (_name, bytes) => {
    await expect(stage(bytes)).rejects.toMatchObject({ code: "invalid_backup" });
    expect(await readdir(stagingRoot)).toEqual([]);
  });

  it("rejects oversized, interrupted, or canceled uploads without leaving a file", async () => {
    const envelope = signed();
    await expect(stage(envelope, envelope.length - 1)).rejects.toMatchObject({ code: "backup_too_large" });
    const options = { stagingRoot, trustedSigner: signing.publicKey };
    async function* interrupted() {
      yield envelope.subarray(0, 120);
      throw new Error("synthetic upload interruption");
    }
    await expect(stageVerifiedDatabaseBackup(Readable.from(interrupted()), options)).rejects.toThrow();
    const signal = AbortSignal.abort();
    await expect(stageVerifiedDatabaseBackup(Readable.from([envelope]), { ...options, signal })).rejects.toThrow();
    expect(await readdir(stagingRoot)).toEqual([]);
  });

  it("does not stage anything if the trusted signer has the wrong key type", async () => {
    await expect(stage(signed(), undefined, signing.privateKey)).rejects.toThrow("configured Ed25519 public key");
    expect(await readdir(stagingRoot)).toEqual([]);
  });
});
