import GLib from 'gi://GLib';
import {SocketHandler} from '../src/lib/devices/socketByProfile.js';

const loop = new GLib.MainLoop(null, false);

function makeHandler(results) {
    const calls = {acquire: 0, release: 0};
    const profileManager = {
        acquireFd() {
            calls.acquire++;
            return Promise.resolve(results.length ? results.shift() : -1);
        },
        releaseFd() {
            calls.release++;
        },
    };
    const handler = new SocketHandler('/org/bluez/hci0/dev_00_00_00_00_00_00',
        profileManager, {type: 'test', uuid: '0000fd2d-0000-1000-8000-00805f9b34fb'});
    handler._retryDelaysMs = [10];
    handler.attached = [];
    handler._attachSocket = fd => {
        handler.attached.push(fd);
        handler.running = true;
        return Promise.resolve();
    };
    return {handler, calls};
}

function check(condition, message) {
    if (!condition)
        throw new Error(message);
}

// Without opt-in, a refused connection is not retried.
const plain = makeHandler([-1, 7]);
plain.handler.startSocket();

// With opt-in, refusals are retried until a connection arrives.
const retry = makeHandler([-1, -1, 7]);
retry.handler._retryConnect = true;
retry.handler.startSocket();

// Destroying the handler stops pending retries.
const stopped = makeHandler([-1, 7]);
stopped.handler._retryConnect = true;
stopped.handler.startSocket();
GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1, () => {
    stopped.handler.destroy();
    return GLib.SOURCE_REMOVE;
});

GLib.timeout_add(GLib.PRIORITY_DEFAULT, 200, () => {
    try {
        check(plain.calls.acquire === 1, `plain: expected 1 attempt, got ${plain.calls.acquire}`);
        check(plain.handler.attached.length === 0, 'plain: should not attach');

        check(retry.calls.acquire === 3, `retry: expected 3 attempts, got ${retry.calls.acquire}`);
        check(retry.handler.attached.length === 1 && retry.handler.attached[0] === 7,
            'retry: should attach fd 7 once');
        check(retry.handler._retryAttempt === 0, 'retry: attempt counter should reset');

        check(stopped.calls.acquire === 1,
            `stopped: expected 1 attempt, got ${stopped.calls.acquire}`);
        check(stopped.handler.attached.length === 0, 'stopped: should not attach');
    } catch (e) {
        logError(e);
        imports.system.exit(1);
    }
    loop.quit();
    return GLib.SOURCE_REMOVE;
});

loop.run();
