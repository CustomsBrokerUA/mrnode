// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import bcrypt from "bcryptjs";
import { GOOGLE_ADMIN_EMAIL } from "../google-auth-policy";
import type { PrismaClient } from "@prisma/client";

vi.mock("server-only", () => ({}));
const dsn = new URL(process.env.DATABASE_URL ?? "postgresql://127.0.0.1:1/off");
const enabled = process.env.MRNODE_GOOGLE_TEST_DB === "1" &&
    dsn.hostname === "127.0.0.1" && dsn.pathname === "/mrnode_google_test";

const pilot = "pilot@gmail.com";
const peer = "peer@gmail.com";
const profile = { sub: "google-pilot", email: pilot, email_verified: true, name: "Pilot Account" };
const stateHash = "a".repeat(64);

describe.runIf(enabled)("Google auth with isolated PostgreSQL", () => {
    let db: PrismaClient;
    let service: typeof import("../google-auth");
    let getDigest: typeof import("../google-auth-intent")["googleDigest"];
    let hash: string;

    beforeAll(async () => {
        db = (await import("../db")).db;
        service = await import("../google-auth");
        getDigest = (await import("../google-auth-intent")).googleDigest;
        hash = await bcrypt.hash("synthetic-existing-password", 4);
    });
    beforeEach(async () => {
        await db.user.deleteMany({ where: { email: { in: [pilot, pilot.toUpperCase(), peer, GOOGLE_ADMIN_EMAIL] } } });
    });
    afterAll(async () => {
        if (!db) return;
        await db.user.deleteMany({ where: { email: { in: [pilot, pilot.toUpperCase(), peer, GOOGLE_ADMIN_EMAIL] } } });
        await db.$disconnect();
    });

    it("does not create from login, then registers without a password and can log back into the same user", async () => {
        expect(await service.applyGoogleIdentity({ mode: "login", stateHash }, profile, profile.sub, undefined, pilot)).toEqual({ ok: false, code: "unlinked" });
        expect(await service.applyGoogleIdentity({ mode: "register", stateHash }, profile, profile.sub, undefined, pilot)).toEqual({ ok: true });
        const account = await db.user.findUniqueOrThrow({ where: { email: pilot }, include: { googleIdentity: true, companies: true } });
        expect(account).toMatchObject({ passwordHash: null, role: "BROKER", companies: [], googleIdentity: { subject: profile.sub }, activeCompanyId: null });
        expect(await service.applyGoogleIdentity({ mode: "login", stateHash }, { ...profile, email: peer }, profile.sub, undefined, pilot)).toEqual({ ok: true });
        expect(await db.user.count({ where: { email: { in: [pilot, peer] } } })).toBe(1);
    });
    it("keeps a quarantined historical account locked even if an old Google binding is present", async () => {
        const user = await db.user.create({data: {email: pilot, recoveryLockedAt: new Date(),
            googleIdentity: {create: {subject: profile.sub, canRecoverByEmail: true}}}});
        const login = {mode: "login" as const, stateHash};
        expect(await service.applyGoogleIdentity(login, profile, profile.sub, undefined, pilot,
            undefined, {publicLogin:true,publicRegistration:true})).toEqual({ok:false,code:"failed"});
        expect(await service.googleAuthAdapter({}).getUserByAccount?.({provider:"google",providerAccountId:profile.sub})).toBeNull();
        expect(await service.googleAuthAdapter({}).getUserByEmail?.(pilot)).toBeNull();
        const recovery = await import("../password-recovery");
        const mail = vi.fn(async () => {});
        expect(await recovery.issueRecoveryLink(db,{googleRegistration:true,origin:"https://app.example.test"},pilot,mail)).toBe(false);
        expect(mail).not.toHaveBeenCalled();
        expect((await db.user.findUniqueOrThrow({where:{id:user.id}})).recoveryLockedAt).toBeInstanceOf(Date);
    });
    it("does not auto-link an existing email irrespective of capitalization", async () => {
        await db.user.create({ data: { email: pilot.toUpperCase(), passwordHash: hash } });
        const result = await service.applyGoogleIdentity({ mode: "register", stateHash }, profile, profile.sub, undefined, pilot);
        expect(result).toEqual({ ok: false, code: "existing" });
        expect(await db.googleIdentity.count()).toBe(0);
    });
    it("links to the same MRNode ID, keeping company access and its session epoch", async () => {
        const user = await db.user.create({ data: { email: pilot, passwordHash: hash, sessionVersion: 3 } });
        const company = await db.company.create({ data: { name: "Synthetic Pilot", edrpou: "1122334455" } });
        try {
            await db.userCompany.create({ data: { userId: user.id, companyId: company.id, role: "VIEWER" } });
            await db.user.update({ where: { id: user.id }, data: { activeCompanyId: company.id } });
            const link = { mode: "link" as const, stateHash, userId: user.id, version: user.sessionVersion, credential: getDigest(hash) };
            expect(await service.applyGoogleIdentity(link, { ...profile, email: peer }, profile.sub, user.id, pilot)).toEqual({ ok: true });
            expect(await db.user.findUnique({ where: { id: user.id }, include: { companies: true, googleIdentity: true } })).toMatchObject({
                id: user.id, email: pilot, sessionVersion: 3, activeCompanyId: company.id, companies: [{ companyId: company.id, role: "VIEWER" }],
                googleIdentity: { userId: user.id, subject: profile.sub },
            });
            expect(await service.googleAuthAdapter({}).getUserByAccount?.({ provider: "google", providerAccountId: profile.sub })).toMatchObject({
                id: user.id, email: pilot, sessionVersion: 3,
            });
        } finally { await db.company.delete({ where: { id: company.id } }); }
    });
    it("does not link without the initiating session/current password or outside the pilot", async () => {
        const user = await db.user.create({ data: { email: pilot, passwordHash: hash, sessionVersion: 2 } });
        const link = { mode: "link" as const, stateHash, userId: user.id, version: 2, credential: getDigest(hash) };
        for (const [intent, active, scope] of [
            [link, undefined, pilot], [link, crypto.randomUUID(), pilot], [link, user.id, peer],
            [{ ...link, credential: getDigest("old") }, user.id, pilot],
            [{ ...link, version: 1 }, user.id, pilot],
        ] as const) {
            expect(await service.applyGoogleIdentity(intent, profile, profile.sub, active, scope)).toMatchObject({ ok: false });
        }
        expect(await db.googleIdentity.count()).toBe(0);
    });
    it("does not allow an administrator, a conflicting identity, or unintended account switching", async () => {
        const user = await db.user.create({ data: { email: pilot, passwordHash: hash, role: "ADMIN" } });
        const link = { mode: "link" as const, stateHash, userId: user.id, version: 0, credential: getDigest(hash) };
        expect(await service.applyGoogleIdentity(link, profile, profile.sub, user.id, pilot)).toMatchObject({ ok: false });
        const other = await db.user.create({
            data: { email: peer, passwordHash: hash, googleIdentity: { create: { subject: profile.sub } } },
        });
        expect(await service.applyGoogleIdentity(link, profile, profile.sub, user.id, pilot)).toEqual({ ok: false, code: "conflict" });
        expect(await service.applyGoogleIdentity({ mode: "login", stateHash }, profile, profile.sub, other.id, peer)).toMatchObject({ ok: false });
    });
    it("creates at most one user concurrently and adds a fallback password only with the same Google identity", async () => {
        const register = { mode: "register" as const, stateHash };
        await Promise.all(Array.from({ length: 4 }, () => service.applyGoogleIdentity(register, profile, profile.sub, undefined, pilot)));
        expect(await db.user.count({ where: { email: pilot } })).toBe(1);
        const user = await db.user.findUniqueOrThrow({ where: { email: pilot } });
        const add = { mode: "password" as const, stateHash, userId: user.id, version: 0, newPasswordHash: hash };
        expect(await service.applyGoogleIdentity(add, { ...profile, sub: "other" }, "other", user.id, pilot)).toMatchObject({ ok: false });
        expect(await service.applyGoogleIdentity(add, profile, profile.sub, user.id, pilot)).toEqual({ ok: true });
        expect(await service.applyGoogleIdentity(add, profile, profile.sub, user.id, pilot)).toMatchObject({ ok: false });
        expect((await db.user.findUniqueOrThrow({ where: { id: user.id } })).passwordHash).toBe(hash);
    });
    it("requires deliberate linking and the exact verified Google Workspace identity for the existing owner", async () => {
        const owner = await db.user.create({ data: { email: GOOGLE_ADMIN_EMAIL, passwordHash: hash, sessionVersion: 2 } });
        const google = { ...profile, email: GOOGLE_ADMIN_EMAIL, hd: "brokerua.com" };
        const link = { mode: "link" as const, stateHash, userId: owner.id, version: 2, credential: getDigest(hash) };
        const callback = (intent: typeof link | { stateHash: string; mode: "register" | "login" }, claims: unknown, id?: string, allowed = owner.id) =>
            service.applyGoogleIdentity(intent, claims, profile.sub, id, GOOGLE_ADMIN_EMAIL, allowed);
        expect(await callback({ mode: "register", stateHash }, google)).toMatchObject({ ok: false });
        expect(await callback({ mode: "login", stateHash }, google)).toMatchObject({ ok: false });
        expect(await callback(link, { ...google, hd: undefined }, owner.id)).toMatchObject({ ok: false });
        expect(await callback(link, { ...google, email: peer }, owner.id)).toMatchObject({ ok: false });
        expect(await callback(link, google, owner.id, crypto.randomUUID())).toMatchObject({ ok: false });
        expect(await callback(link, google, owner.id)).toEqual({ ok: true });
        expect(await callback({ mode: "login", stateHash }, google)).toEqual({ ok: true });
        expect(await db.user.findUniqueOrThrow({ where: { id: owner.id } })).toMatchObject({ email: GOOGLE_ADMIN_EMAIL, passwordHash: hash, sessionVersion: 2 });
    });
    it("lets public linking open first, then protects each new Google-only account with independent recovery", async () => {
        const scope = { publicLogin: true, publicRegistration: false };
        const intent = { mode: "register" as const, stateHash };
        expect(await service.applyGoogleIdentity(intent, profile, profile.sub, undefined, undefined, undefined, scope)).toMatchObject({ ok: false });
        expect(await db.user.count({ where: { email: pilot } })).toBe(0);
        const open = { ...scope, publicRegistration: true };
        expect(await service.applyGoogleIdentity(intent, profile, profile.sub, undefined, undefined, undefined, open)).toEqual({ ok: true });
        const user = await db.user.findUniqueOrThrow({ where: { email: pilot }, include: { googleIdentity: true } });
        expect(user.googleIdentity?.canRecoverByEmail).toBe(true);
        expect(await service.applyGoogleIdentity({ mode: "login", stateHash }, profile, profile.sub, undefined, undefined, undefined, scope)).toEqual({ ok: true });
        const recovered = await import("../password-recovery");
        const recovery = { googleRegistration: true, origin: "https://app.example.test" };
        let url = "";
        expect(await recovered.issueRecoveryLink(db, recovery, peer, async () => { throw Error("Unexpected mail"); })).toBe(false);
        expect(await recovered.issueRecoveryLink(db, recovery, pilot, async (email, link) => {
            expect(email).toBe(pilot); url = link;
        })).toBe(true);
        const token = new URLSearchParams(new URL(url).hash.slice(1)).get("token");
        // Recovery policy is independent from public Google login and registration toggles.
        expect(await recovered.consumeRecoveryLink(db, recovery, token, "local-fallback-password", "local-fallback-password")).toMatchObject({ ok: true });
        expect(await recovered.consumeRecoveryLink(db, recovery, token, "local-fallback-password", "local-fallback-password")).toMatchObject({ ok: false });
        const changed = await db.user.findUniqueOrThrow({ where: { id: user.id } });
        expect(changed.sessionVersion).toBe(user.sessionVersion + 1);
        expect(await bcrypt.compare("local-fallback-password", changed.passwordHash!)).toBe(true);
    });
    it("keeps public linking explicit and requires the same confirmed email", async () => {
        const user = await db.user.create({ data: { email: pilot, passwordHash: hash } });
        const intent = { mode: "link" as const, stateHash, userId: user.id, version: 0, credential: getDigest(hash) };
        const publicLaunch = { publicLogin: true, publicRegistration: false };
        expect(await service.applyGoogleIdentity(intent, {...profile, email: peer}, profile.sub, user.id, undefined, undefined, publicLaunch)).toEqual({ ok: false, code: "email-mismatch" });
        expect(await service.applyGoogleIdentity(intent, profile, profile.sub, user.id, undefined, undefined, publicLaunch)).toEqual({ ok: true });
        expect((await db.googleIdentity.findUniqueOrThrow({ where: { userId: user.id } })).canRecoverByEmail).toBe(false);
    });
    it("keeps invitation pending and does not change roles when signing up with an invitation", async () => {
        const company = await db.company.create({ data: { name: "Synthetic Invite", edrpou: "1122334455" } });
        const admin = await db.user.create({ data: { email: peer, passwordHash: hash } });
        vi.stubEnv("MRNODE_INVITE_EMAIL_VERIFICATION_ENABLED", "1");
        try {
            const base = { companyId: company.id, role: "VIEWER", invitedBy: admin.id, requiresEmailConfirmation: true, expiresAt: new Date(Date.now() + 60_000) };
            const wrong = await db.companyInvitation.create({ data: { ...base, email: peer, token: "b".repeat(64) } });
            const right = await db.companyInvitation.create({ data: { ...base, email: pilot, token: "c".repeat(64) } });
            expect(await service.applyGoogleIdentity({ mode: "register", stateHash, invite: wrong.token }, profile, profile.sub, undefined, pilot)).toEqual({ ok: false, code: "invite" });
            expect(await service.applyGoogleIdentity({ mode: "register", stateHash, invite: right.token }, profile, profile.sub, undefined, pilot)).toEqual({ ok: true });
            const joined = await db.user.findUniqueOrThrow({ where: { email: pilot }, include: { companies: true } });
            expect(joined.companies).toEqual([]);
            expect(await db.companyInvitation.findUnique({ where: { id: right.id } })).toMatchObject({ status: "PENDING", acceptedAt: null });
        } finally {
            vi.unstubAllEnvs();
            await db.company.delete({ where: { id: company.id } });
        }
    });
    it("only allows administrator Google sign-in through the existing pinned identity", async () => {
        const owner = await db.user.create({ data: { email: GOOGLE_ADMIN_EMAIL, passwordHash: hash, role: "ADMIN" } });
        const ownerProfile = { sub: "google-owner-existing", email: GOOGLE_ADMIN_EMAIL, email_verified: true, hd: "brokerua.com" };
        const scope = { publicLogin: true, publicRegistration: true, adminOwnerLogin: true };
        const params = [undefined, GOOGLE_ADMIN_EMAIL, owner.id, scope] as const;
        expect(await service.applyGoogleIdentity({ mode: "login", stateHash }, ownerProfile, ownerProfile.sub, ...params)).toMatchObject({ ok: false });
        const link = { mode: "link" as const, stateHash, userId: owner.id, version: owner.sessionVersion, credential: getDigest(hash) };
        expect(await service.applyGoogleIdentity(link, ownerProfile, ownerProfile.sub, owner.id, GOOGLE_ADMIN_EMAIL, owner.id, scope)).toMatchObject({ ok: false });
        await db.googleIdentity.create({ data: { userId: owner.id, subject: ownerProfile.sub } });
        expect(await service.applyGoogleIdentity({ mode: "login", stateHash }, ownerProfile, ownerProfile.sub, ...params)).toEqual({ ok: true });
        expect(await service.applyGoogleIdentity({ mode: "register", stateHash }, ownerProfile, ownerProfile.sub, ...params)).toMatchObject({ ok: false });
        expect(await service.applyGoogleIdentity({ mode: "login", stateHash }, { ...ownerProfile, hd: undefined }, ownerProfile.sub, ...params)).toMatchObject({ ok: false });
        expect(await service.applyGoogleIdentity({ mode: "login", stateHash }, { ...ownerProfile, sub: "unlinked-owner" }, "unlinked-owner", ...params)).toMatchObject({ ok: false });
        expect(await service.applyGoogleIdentity({ mode: "login", stateHash }, ownerProfile, ownerProfile.sub, undefined, GOOGLE_ADMIN_EMAIL, undefined, { publicLogin: true })).toMatchObject({ ok: false });
    });
});
