import "dotenv/config";
import { createHash } from "node:crypto";
import { PrismaClient } from "@prisma/client";

declare global {
    var prisma: PrismaClient | undefined;
    var mrnodeSharedPrisma: { identity: string; client: PrismaClient } | undefined;
}

const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) {
    throw new Error("Missing DATABASE_URL environment variable");
}

const createClient = (url: string) => new PrismaClient({ datasources: { db: { url } } });

function sharedClient(url: string) {
    // For the constrained migration host only: Next.js can load the module
    // from multiple server bundles in the same process. One pool reserves
    // independent connections for the encrypted backup and maintenance.
    let parsed: URL;
    try { parsed = new URL(url); } catch { throw new Error('Shared database requires a valid PostgreSQL URL'); }
    if (!['postgres:', 'postgresql:'].includes(parsed.protocol)) throw new Error('Shared database requires a valid PostgreSQL URL');
    if (parsed.searchParams.getAll('connection_limit').length !== 1 || parsed.searchParams.get('connection_limit') !== '2') {
        throw new Error("Shared database pool requires connection_limit=2");
    }
    const identity = createHash('sha256').update(url).digest('hex');
    const current = globalThis.mrnodeSharedPrisma;
    if (current && current.identity !== identity) {
        throw new Error("Database connection configuration changed; restart required");
    }
    return (globalThis.mrnodeSharedPrisma ??= { identity, client: createClient(url) }).client;
}

const shared = process.env.MRNODE_DATABASE_SHARED_POOL === '1';
export const db = shared ? sharedClient(DATABASE_URL) : globalThis.prisma || createClient(DATABASE_URL);

if (!shared && process.env.NODE_ENV !== "production") globalThis.prisma = db;
