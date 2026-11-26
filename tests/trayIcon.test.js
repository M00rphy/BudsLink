import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {TrayIcon} from '../src/lib/trayIcon.js';

const APP_ID = 'io.github.maniacx.BudsLink';
const connection = Gio.bus_get_sync(Gio.BusType.SESSION, null);
const loop = new GLib.MainLoop(null, false);
let registered = false;
let activated = false;

const watcher = Gio.DBusExportedObject.wrapJSObject(`<node>
  <interface name="org.kde.StatusNotifierWatcher">
    <method name="RegisterStatusNotifierItem"><arg type="s" direction="in"/></method>
  </interface>
</node>`, {
    RegisterStatusNotifierItem(service) {
        if (service !== APP_ID)
            throw new Error(`Unexpected service: ${service}`);
        registered = true;
    },
});
watcher.export(connection, '/StatusNotifierWatcher');
connection.call_sync('org.freedesktop.DBus', '/org/freedesktop/DBus',
    'org.freedesktop.DBus', 'RequestName',
    new GLib.Variant('(su)', ['org.kde.StatusNotifierWatcher', 0]),
    null, Gio.DBusCallFlags.NONE, -1, null);
connection.call_sync('org.freedesktop.DBus', '/org/freedesktop/DBus',
    'org.freedesktop.DBus', 'RequestName',
    new GLib.Variant('(su)', [APP_ID, 0]),
    null, Gio.DBusCallFlags.NONE, -1, null);

const tray = new TrayIcon(connection, APP_ID, () => { activated = true; }, {
    error(e) { throw e; },
});

GLib.timeout_add(GLib.PRIORITY_DEFAULT, 100, () => {
    if (!tray.available)
        return GLib.SOURCE_CONTINUE;
    if (!registered)
        throw new Error('Watcher did not register the tray icon');
    connection.call(APP_ID, '/StatusNotifierItem',
        'org.freedesktop.DBus.Properties', 'GetAll',
        new GLib.Variant('(s)', ['org.kde.StatusNotifierItem']), null,
        Gio.DBusCallFlags.NONE, -1, null, (conn, result) => {
            const [props] = conn.call_finish(result).deepUnpack();
            if (props.IconName.deepUnpack() !== 'audio-headphones-symbolic' ||
                props.Status.deepUnpack() !== 'Active')
                throw new Error('Tray properties are incorrect');
            conn.call(APP_ID, '/StatusNotifierItem',
                'org.kde.StatusNotifierItem', 'Activate',
                new GLib.Variant('(ii)', [0, 0]), null,
                Gio.DBusCallFlags.NONE, -1, null, (bus, reply) => {
                    bus.call_finish(reply);
                    if (!activated)
                        throw new Error('Tray activation was not delivered');
                    completed = true;
                    tray.destroy();
                    watcher.unexport();
                    loop.quit();
                });
        });
    return GLib.SOURCE_REMOVE;
});
let completed = false;
GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 3, () => {
    if (!completed)
        loop.quit();
    return GLib.SOURCE_REMOVE;
});
loop.run();
if (!completed)
    throw new Error('Timed out waiting for tray registration');
