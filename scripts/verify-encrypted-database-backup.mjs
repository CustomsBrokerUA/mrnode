// Offline verifier/extractor (Node 20.10+). Only the locally pinned PUBLIC signing key
// is read. The owner identity and any database configuration are not accepted here.
import { createPublicKey } from "node:crypto";
import { constants, createReadStream, createWriteStream } from "node:fs";
import { open, rm } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import {
  DATABASE_BACKUP_ENVELOPE_HEADER_BYTES,
  stageVerifiedDatabaseBackup,
} from "../src/lib/simple-database-backup/envelope-validator.mjs";

async function main(args) {
  if (args.length !== 3) {
    console.error("Usage: node scripts/verify-encrypted-database-backup.mjs <pinned-ed25519-public.pem> <backup.mrnode> <new-output.age>");
    return 2;
  }
  const [trustedPemPath, envelopePath, outputPath] = args;
  if (!outputPath.endsWith(".age")) {
    console.error("Output must have the .age extension.");
    return 2;
  }
  const trustedPem = await open(trustedPemPath, constants.O_RDONLY | constants.O_NONBLOCK);
  let trustedSigner;
  try {
    const stats = await trustedPem.stat();
    if (!stats.isFile() || stats.size > 4096) throw new Error("Invalid local signing key file");
    const pem = (await trustedPem.readFile("ascii")).trim();
    if (!/^-----BEGIN PUBLIC KEY-----\r?\n[A-Za-z0-9+/=\r\n]+-----END PUBLIC KEY-----$/.test(pem)) {
      throw new Error("Only a pinned public signing key is accepted");
    }
    trustedSigner = createPublicKey(pem);
  } finally {
    await trustedPem.close();
  }

  const input = await open(envelopePath, constants.O_RDONLY | constants.O_NONBLOCK);
  let stage;
  try {
    if (!(await input.stat()).isFile()) throw new Error("Invalid envelope file");
    stage = await stageVerifiedDatabaseBackup(input.createReadStream({ autoClose: false }), { trustedSigner });
  } finally {
    await input.close();
  }

  try {
    // Refuse overwrite. Decode only the verified private copy, never the original path.
    const output = createWriteStream(outputPath, { flags: "wx", mode: 0o600, flush: true });
    let created = false;
    output.once("open", () => { created = true; });
    try {
      await pipeline(
        createReadStream(stage.path, { start: DATABASE_BACKUP_ENVELOPE_HEADER_BYTES }),
        output,
      );
    } catch (error) {
      if (created) await rm(outputPath, { force: true });
      throw error;
    }
    console.log("Original encrypted envelope verified and extracted. No decryption or database restore was performed.");
    return 0;
  } finally {
    await stage.release();
  }
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch {
  console.error("Backup verification or extraction failed. No restore was performed.");
  process.exitCode = 1;
}
