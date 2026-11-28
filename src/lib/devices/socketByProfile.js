'use strict';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';

import {createLogger, getDeviceIdentifier} from './logger.js';

const LOG_BYTES = true;

// Used when a subclass sets _retryConnect: the earbuds' control channel can be
// held by another host (dual connection), so keep trying until it is released.
const CONNECT_RETRY_DELAYS_MS = [5000, 10000, 20000, 30000];

function pathToMac(path) {
    const idx = path.indexOf('dev_');
    if (idx === -1)
        return '';

    return path.substring(idx + 4).replace(/_/g, ':');
}

export const SocketHandler = GObject.registerClass({
    GTypeName: 'BudsLink_SocketHandler',
}, class SocketHandler extends GObject.Object {
    constructor(devicePath, profileManager, profile, fallback = null) {
        super();
        const subclassName = this.constructor.name;
        const identifier = getDeviceIdentifier(devicePath);
        const tag = `SocketHandler-${subclassName}-${identifier}`;
        this._socketLog = createLogger(tag);
        this._devicePath = devicePath;
        this._profileManager = profileManager;
        this._profile = profile;
        this.running = false;
        this._cancellable = new Gio.Cancellable();
        this._output_queue = [];
        this._fallback = fallback;
        this._retryConnect = false;
        this._retryDelaysMs = CONNECT_RETRY_DELAYS_MS;
        this._retryAttempt = 0;
        this._retryTimeoutId = null;
        this._stopped = false;
    }

    /* eslint-disable no-await-in-loop */
    async startSocket() {
        if (this._stopped)
            return;

        const fd = await this._profileManager.acquireFd(
            this._profile.type,
            this._profile.uuid,
            this._devicePath
        );

        if (this._stopped) {
            if (fd !== -1)
                this._discardFd(fd);
            return;
        }

        if (fd !== -1) {
            this._retryAttempt = 0;
            await this._attachSocket(fd);
            return;
        }

        if (this._fallback) {
            let BudsLinkBluetooth;
            try {
                BudsLinkBluetooth = (await import('gi://BudsLinkBluetooth')).default;
            } catch (e) {
                this._socketLog.error(e, 'Failed to load BudsLinkBluetooth');
                return;
            }

            if (this._fallback.psm) {
                const mac = pathToMac(this._devicePath);

                for (const psm of this._fallback.psm) {
                    try {
                        const l2capFd = BudsLinkBluetooth.l2cap_connect(mac, psm);
                        if (l2capFd >= 0) {
                            await this._attachSocket(l2capFd);
                            break;
                        }

                        this._socketLog.info(`L2CAP fallback connection failed for PSM ${psm}`);
                    } catch (e) {
                        this._socketLog.error(e, `L2CAP fallback connection failed for PSM ${psm}`);
                    }
                }
            } else if (this._fallback.channel) {
                const mac = pathToMac(this._devicePath);

                for (const channel of this._fallback.channel) {
                    try {
                        const rfcommFd = BudsLinkBluetooth.budslink_rfcomm_connect(mac, channel);
                        if (rfcommFd >= 0) {
                            await this._attachSocket(rfcommFd);
                            break;
                        }

                        this._socketLog.info(
                            `RFCOMM fallback connection failed for channel ${channel}`
                        );
                    } catch (e) {
                        this._socketLog.error(
                            e, `RFCOMM fallback connection failed for channel ${channel}`
                        );
                    }
                }
            }
        }

        if (!this.running)
            this._scheduleConnectRetry();
    }
    /* eslint-enable no-await-in-loop */

    _scheduleConnectRetry() {
        if (!this._retryConnect || this._stopped || this._retryTimeoutId)
            return;

        const delays = this._retryDelaysMs;
        const delay = delays[Math.min(this._retryAttempt, delays.length - 1)];
        this._retryAttempt++;

        this._socketLog.info(`Profile connection unavailable, retrying in ${delay / 1000}s`);
        this._retryTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
            this._retryTimeoutId = null;
            this.startSocket();
            return GLib.SOURCE_REMOVE;
        });
    }

    _discardFd(fd) {
        try {
            Gio.Socket.new_from_fd(fd).close();
        } catch (e) {
            this._socketLog.error(e, 'Error closing discarded fd');
        }
        this._profileManager.releaseFd(this._devicePath, true);
    }

    // Credits: GSCConnect
    // https://github.com/jtojnar/gnome-shell-extension-gsconnect/
    // blob/bb77316b75f330740ffc3523cd1496b5db0f8199/src/service/bluetooth.js#L321

    async _attachSocket(fd) {
        this._socketLog.info(`Starting socket with fd: ${fd}`);
        try {
            this._socket = Gio.Socket.new_from_fd(fd);
        } catch (e) {
            this._socketLog.error(e, 'Error creating socket by fd');
            return;
        }
        this._connection = this._socket.connection_factory_create_connection();
        this._input_stream = this._connection.get_input_stream();
        this._output_stream = this._connection.get_output_stream();

        this.running = true;
        this._sending = false;

        try {
            this._receiveLoop();
            await this.postConnectInitialization();
        } catch (e) {
            this._socketLog.error(e, 'Error post connection initialization');
            this.destroy();
        }
    }

    async _receiveLoop() {
        if (!this.running)
            return;

        try {
            const bytes = await this._input_stream.read_bytes_async(
                1024, GLib.PRIORITY_DEFAULT, this._cancellable
            );

            if (!bytes || bytes.get_size() === 0) {
                this._socketLog.info('Received empty or null data — stopping receive loop');
                this.destroy();
                return;
            }

            const array = bytes.toArray();

            if (LOG_BYTES) {
                this._socketLog.bytes('⬅ Received:', Array.from(array).map(
                    b => b.toString(16).padStart(2, '0')).join(' '));
            }

            this.processData(array);

            this._receiveLoop();
        } catch (e) {
            if (e && e.code === Gio.IOErrorEnum.CANCELLED)
                return;

            this._socketLog.error(e, 'SocketHandler Disconnected');
            this.destroy();
        }
    }

    async sendMessage(packet) {
        if (!this.running)
            return;

        if (LOG_BYTES) {
            this._socketLog.bytes('➡ Sent', Array.from(packet).map(
                b => b.toString(16).padStart(2, '0')).join(' '));
        }

        this._output_queue.push(Uint8Array.from(packet));
        if (this._sending)
            return;

        this._sending = true;

        while (this._output_queue.length > 0 && this.running) {
            const buf = this._output_queue.shift();
            try {
            // eslint-disable-next-line no-await-in-loop
                await this._output_stream.write_all_async(
                    buf, GLib.PRIORITY_DEFAULT, this._cancellable, null
                );
            } catch (e) {
                this._socketLog.error(e, 'Send Message');
                this.destroy();
                this._disconnectProfileCb?.();
                break;
            }
        }

        this._sending = false;
    }

    postConnectInitialization() {
    }

    processData() {
    }

    destroy() {
        this._stopped = true;
        if (this._retryTimeoutId)
            GLib.source_remove(this._retryTimeoutId);
        this._retryTimeoutId = null;

        if (!this.running)
            return;

        this.running = false;
        this._cancellable.cancel();
        this._output_queue =  [];
        this._socketLog.info('Destroying socket');

        try {
            this._connection?.close(null);
        } catch (e) {
            this._socketLog.error(e, 'Error closing Gio.SocketConnection');
        }

        try {
            this._socket?.close();
        } catch (e) {
            this._socketLog.error(e, 'Error closing Gio.Socket');
        }
        this._connection = null;
        this._input_stream = null;
        this._output_stream = null;
        this._socket = null;
        this._profileManager.releaseFd(this._devicePath, true);
    }
});

