// Synthetic test only. Uses a real child process and a simulated provider tick.
import { fork } from 'node:child_process';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { createScheduledWorkerSupervisor } from '../../src/lib/scheduled-worker-supervisor.ts';

if (process.argv[2] === 'fixture-child' && typeof process.send === 'function') {
    const supervisor = createScheduledWorkerSupervisor();
    let release;
    let ticks = 0;
    const hold = new Promise(resolve => { release = resolve; });
    supervisor.start('customs-sync', 1, async () => { ticks++; process.send({ type: 'entered' }); await hold; }, () => {});
    process.on('message', async kind => {
        if (kind === 'drain') {
            const status = await supervisor.drain(25);
            const restarted = supervisor.start('invite-mail', 1, async () => { ticks++; }, () => {});
            process.send({ type: 'drain-status', status, restarted });
        } else if (kind === 'finish') {
            release();
            const status = await supervisor.drain(1000);
            process.send({ type: 'finished', status, ticks }, () => process.disconnect());
        }
    });
} else {
    const child = fork(new URL(import.meta.url), ['fixture-child'], {
        execArgv: ['--experimental-strip-types'], env: { PATH: process.env.PATH },
    });
    const deadline = setTimeout(() => child.kill('SIGKILL'), 5000);
    try {
        const receive = () => Promise.race([
            once(child, 'message').then(([message]) => message),
            once(child, 'exit').then(() => { throw new Error('Worker fixture exited early'); }),
        ]);
        const exited = once(child, 'exit');
        assert.deepEqual(await receive(), { type: 'entered' });
        const state = receive(); child.send('drain');
        assert.deepEqual(await state, { type: 'drain-status', status: 'timed-out', restarted: false });
        const finish = receive(); child.send('finish');
        assert.deepEqual(await finish, { type: 'finished', status: 'idle', ticks: 1 });
        assert.deepEqual(await exited, [0, null]);
        console.log('PASS: admitted tick drained before the isolated worker process exited');
    } finally {
        clearTimeout(deadline);
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }
}
