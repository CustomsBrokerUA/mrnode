// Shared Node-compatible implementation keeps the application and offline CLI in sync.
import { stageVerifiedDatabaseBackup } from './envelope-validator.mjs';
export { stageVerifiedDatabaseBackup };
export { BackupUploadError, DATABASE_BACKUP_ENVELOPE_HEADER_BYTES, MAX_DATABASE_BACKUP_UPLOAD_BYTES } from './envelope-validator.mjs';
export type VerifiedEncryptedBackup = Awaited<ReturnType<typeof stageVerifiedDatabaseBackup>>;
