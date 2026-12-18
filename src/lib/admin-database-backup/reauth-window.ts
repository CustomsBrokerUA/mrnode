import 'server-only';
import type { PrismaClient } from '@prisma/client';
import { z } from 'zod';

/** Shared by all web instances; clock and update are owned by PostgreSQL. */
export class PostgresBackupAttemptWindow {
    private readonly installationId: string;
    constructor(private readonly control: Pick<PrismaClient, '$queryRaw'>, installationId: string) {
        this.installationId = z.uuid().parse(installationId);
    }

    async claim(): Promise<boolean> {
        const rows = await this.control.$queryRaw<Array<{ attempts: number }>>`
            INSERT INTO mrnode_control.reauth_window AS w (installation_id, blocked_until, attempts)
            VALUES (${this.installationId}::uuid, statement_timestamp() + INTERVAL '10 minutes', 1)
            ON CONFLICT (installation_id) DO UPDATE
            SET attempts = CASE WHEN w.blocked_until <= statement_timestamp() THEN 1 ELSE w.attempts + 1 END,
                blocked_until = CASE WHEN w.blocked_until <= statement_timestamp()
                    THEN statement_timestamp() + INTERVAL '10 minutes' ELSE w.blocked_until END
            WHERE w.blocked_until <= statement_timestamp() OR w.attempts < 8
            RETURNING attempts
        `;
        // No operation, success or failure, refills the budget prematurely.
        return rows.length === 1;
    }
}
