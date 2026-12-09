// Fixture harness for the temporary Render QA service. Never merge to main.
const { spawn, execFileSync } = require('node:child_process');
const ownerEmail = 'owner@invitation-qa.example.invalid';
const newcomerEmail = 'newcomer@invitation-qa.example.invalid';
const dbHost = /^dpg-dccg44p42hec73dakia0-a(?:\.[a-z0-9.-]+)?$/;
const service = 'mrnode-invitation-qa';
function verifyStage() {
  const url = new URL(process.env.DATABASE_URL ?? 'postgresql://not-configured');
  if (process.env.MRNODE_INVITATION_QA !== '1' ||
      process.env.RENDER_SERVICE_NAME !== service ||
      !dbHost.test(url.hostname) ||
      process.env.MRNODE_INVITE_MAIL_KEY !== 'non-delivering-qa-fixture' ||
      (process.env.QA_OWNER_PASSWORD ?? '').length < 22 ||
      (process.env.AUTH_SECRET ?? '').length < 32) throw new Error('Refusing to run outside the designated isolated QA service and DB');
}
verifyStage();
if (process.env.MRNODE_QA_PRELOAD === '1') {
  const send = globalThis.fetch;
  globalThis.fetch = async function(input, init) {
    const uri = new URL(typeof input === 'string' ? input : (input.url ?? input));
    if (uri.origin !== 'https://api.resend.com') return send(input, init);
    if (uri.pathname !== '/emails' || init?.method !== 'POST') return new Response('{}', {status: 400});
    const msg = JSON.parse(init.body);
    const otp = String(msg.text).match(/Ваш код підтвердження: (\d{6})\n/);
    if (!Array.isArray(msg.to) || msg.to.length !== 1 || msg.to[0] !== newcomerEmail || !otp)
      return new Response('{}', {status: 400});
    console.info('[invitation-qa] simulated mail for synthetic account; code:', otp[1]);
    return Response.json({id: 'synthetic-qa-delivery'});
  };
} else {
  async function run() {
    execFileSync(process.execPath, ['node_modules/prisma/build/index.js', 'db', 'push', '--skip-generate'], {stdio: 'inherit'});
    const { PrismaClient } = require('@prisma/client');
    const { hash } = require('bcryptjs');
    const db = new PrismaClient();
    try {
      const passwordHash = await hash(process.env.QA_OWNER_PASSWORD, 12);
      const owner = await db.user.upsert({
        where: {email: ownerEmail},
        create: {email: ownerEmail, fullName: 'Власник QA', passwordHash},
        update: {passwordHash},
      });
      const company = await db.company.upsert({
        where: {edrpou:'87654321'},
        create: {edrpou:'87654321',name:'Тестова компанія QA'},
        update: {},
      });
      await db.userCompany.upsert({
        where:{userId_companyId:{userId:owner.id,companyId:company.id}},
        create:{userId:owner.id,companyId:company.id,role:'OWNER',isActive:true},
        update:{role:'OWNER',isActive:true},
      });
      await db.user.update({where:{id:owner.id},data:{activeCompanyId:company.id}});
    } finally { await db.$disconnect(); }
    const child = spawn(process.execPath, ['--require',__filename,'node_modules/next/dist/bin/next','start','-H','0.0.0.0'], {
      stdio:'inherit', env:{...process.env, MRNODE_QA_PRELOAD:'1'},
    });
    child.once('error', () => process.exit(1));
    child.once('exit', (code) => process.exit(code ?? 1));
    for (const signal of ['SIGTERM','SIGINT']) process.on(signal, () => child.kill(signal));
  }
  run().catch(() => {console.error('[invitation-qa] bootstrap failed'); process.exit(1);});
}
