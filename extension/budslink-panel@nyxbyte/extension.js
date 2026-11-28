import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';
import Clutter from 'gi://Clutter';
import Shell from 'gi://Shell';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

const BUS_NAME = 'io.github.maniacx.BudsLink';
const MANAGER_PATH = '/io/github/maniacx/BudsLink';
const MANAGER_IFACE = 'io.github.maniacx.BudsLink.DeviceManager';
const DEVICE_IFACE = 'io.github.maniacx.BudsLink.Device';
const CLIENT_ID = 'budslink-panel';
// BudsLink keeps running while a client renews its hold within 135 s.
const HEARTBEAT_SECONDS = 120;

function parseJson(proxy, name) {
    const value = proxy.get_cached_property(name);
    if (!value)
        return {};
    try {
        return JSON.parse(value.unpack());
    } catch {
        return {};
    }
}

function batteryIconName(level, status) {
    const step = Math.max(0, Math.min(100, Math.round(level / 10) * 10));
    const charging = status === 'charging' ? '-charging' : '';
    return `battery-level-${step}${charging}-symbolic`;
}

const BudsIndicator = GObject.registerClass(
class BudsIndicator extends PanelMenu.Button {
    constructor(iconDir) {
        super(0.5, 'BudsLink Panel');
        this._iconDir = iconDir;

        const box = new St.BoxLayout({style_class: 'panel-status-menu-box'});
        this._icon = new St.Icon({
            icon_name: 'audio-headphones-symbolic',
            style_class: 'system-status-icon',
        });
        this._label = new St.Label({
            text: '',
            y_align: Clutter.ActorAlign.CENTER,
        });
        box.add_child(this._icon);
        box.add_child(this._label);
        this.add_child(box);

        this._devices = new Map();
        this._devicesSection = new PopupMenu.PopupMenuSection();
        this.menu.addMenuItem(this._devicesSection);

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this.menu.addAction('Open BudsLink', () => {
            Shell.AppSystem.get_default().lookup_app(`${BUS_NAME}.desktop`)?.activate();
        });

        this._cancellable = new Gio.Cancellable();
        this._bus = Gio.DBus.session;

        this._signalIds = [
            this._bus.signal_subscribe(BUS_NAME, MANAGER_IFACE, 'DeviceAdded', MANAGER_PATH,
                null, Gio.DBusSignalFlags.NONE, (...args) => this._addDevice(args[5].deepUnpack()[0])),
            this._bus.signal_subscribe(BUS_NAME, MANAGER_IFACE, 'DeviceRemoved', MANAGER_PATH,
                null, Gio.DBusSignalFlags.NONE, (...args) => this._removeDevice(args[5].deepUnpack()[0])),
        ];

        this._watchId = Gio.bus_watch_name_on_connection(this._bus, BUS_NAME,
            Gio.BusNameWatcherFlags.NONE,
            () => this._listDevices(),
            () => this._clearDevices());

        this._heartbeat();
        this._heartbeatId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT,
            HEARTBEAT_SECONDS, () => {
                this._heartbeat();
                return GLib.SOURCE_CONTINUE;
            });

        this._refresh();
    }

    _callManager(method, params, cb) {
        this._bus.call(BUS_NAME, MANAGER_PATH, MANAGER_IFACE, method, params, null,
            Gio.DBusCallFlags.NONE, -1, this._cancellable, (bus, res) => {
                try {
                    const reply = bus.call_finish(res);
                    cb?.(reply);
                } catch (e) {
                    if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        console.debug(`BudsLink Panel: ${method} failed: ${e.message}`);
                }
            });
    }

    // Holding the service also starts BudsLink in the background if it is not running.
    _heartbeat() {
        this._callManager('HoldService', new GLib.Variant('(s)', [CLIENT_ID]));
    }

    _listDevices() {
        this._callManager('ListDevices', null, reply => {
            const [paths] = reply.deepUnpack();
            for (const path of paths)
                this._addDevice(path);
        });
    }

    _addDevice(path) {
        if (this._devices.has(path))
            return;

        const entry = {proxy: null, section: new PopupMenu.PopupMenuSection(), changedId: 0};
        this._devices.set(path, entry);
        this._devicesSection.addMenuItem(entry.section);

        Gio.DBusProxy.new(this._bus, Gio.DBusProxyFlags.NONE, null, BUS_NAME, path,
            DEVICE_IFACE, this._cancellable, (_src, res) => {
                let proxy;
                try {
                    proxy = Gio.DBusProxy.new_finish(res);
                } catch (e) {
                    if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        this._removeDevice(path);
                    return;
                }
                if (this._devices.get(path) !== entry)
                    return;
                entry.proxy = proxy;
                entry.changedId = proxy.connect('g-properties-changed',
                    () => this._rebuildDevice(entry));
                this._rebuildDevice(entry);
            });
    }

    _removeDevice(path) {
        const entry = this._devices.get(path);
        if (!entry)
            return;
        if (entry.changedId)
            entry.proxy.disconnect(entry.changedId);
        entry.section.destroy();
        this._devices.delete(path);
        this._refresh();
    }

    _clearDevices() {
        for (const path of [...this._devices.keys()])
            this._removeDevice(path);
    }

    _rebuildDevice(entry) {
        const {proxy, section} = entry;
        const config = parseJson(proxy, 'Config');
        const state = parseJson(proxy, 'State');
        const alias = proxy.get_cached_property('Alias')?.unpack() ?? 'Headphones';

        entry.state = state;
        section.removeAll();

        const title = new PopupMenu.PopupMenuItem(alias, {reactive: false});
        title.label.add_style_class_name('budslink-panel-title');
        section.addMenuItem(title);

        const multiple = Boolean(config.battery2Icon);
        const names = multiple ? ['Left', 'Right', 'Case'] : ['Battery'];
        names.forEach((name, i) => {
            const n = i + 1;
            const level = state[`battery${n}Level`] ?? 0;
            const status = state[`battery${n}Status`] ?? 'disconnected';
            if (status === 'disconnected' && level <= 0)
                return;
            const charging = status === 'charging' ? ' (charging)' : '';
            const item = new PopupMenu.PopupImageMenuItem(`${name}: ${level}%${charging}`,
                batteryIconName(level, status), {reactive: false});
            section.addMenuItem(item);
        });

        if (state.toggle1Visible) {
            section.addMenuItem(new PopupMenu.PopupSeparatorMenuItem(config.toggle1Title || 'Noise Control'));
            for (let i = 1; i <= 4; i++) {
                const name = config[`toggle1Button${i}Name`];
                if (!name)
                    continue;
                const item = new PopupMenu.PopupImageMenuItem(name,
                    this._toggleIcon(config[`toggle1Button${i}Icon`]));
                item.setOrnament(state.toggle1State === i
                    ? PopupMenu.Ornament.DOT : PopupMenu.Ornament.NONE);
                item.connect('activate', () => {
                    proxy.call('UiAction', new GLib.Variant('(si)', ['toggle1State', i]),
                        Gio.DBusCallFlags.NONE, -1, this._cancellable, null);
                });
                section.addMenuItem(item);
            }
        }

        this._refresh();
    }

    _toggleIcon(name) {
        if (name) {
            const file = Gio.File.new_for_path(`${this._iconDir}/${name}.svg`);
            if (file.query_exists(null))
                return new Gio.FileIcon({file});
        }
        return Gio.ThemedIcon.new('audio-headphones-symbolic');
    }

    _refresh() {
        const levels = [...this._devices.values()]
            .map(e => e.state?.computedBatteryLevel)
            .filter(l => typeof l === 'number' && l > 0);

        this.visible = this._devices.size > 0;
        this._label.text = levels.length ? ` ${levels.map(l => `${l}%`).join(' · ')}` : '';
    }

    destroy() {
        this._cancellable.cancel();
        if (this._heartbeatId)
            GLib.source_remove(this._heartbeatId);
        this._heartbeatId = 0;
        for (const id of this._signalIds)
            this._bus.signal_unsubscribe(id);
        this._signalIds = [];
        if (this._watchId)
            Gio.bus_unwatch_name(this._watchId);
        this._watchId = 0;
        for (const entry of this._devices.values()) {
            if (entry.changedId)
                entry.proxy.disconnect(entry.changedId);
        }
        this._devices.clear();

        this._bus.call(BUS_NAME, MANAGER_PATH, MANAGER_IFACE, 'ReleaseService',
            new GLib.Variant('(s)', [CLIENT_ID]), null, Gio.DBusCallFlags.NONE, -1, null, null);

        super.destroy();
    }
});

export default class BudsLinkPanelExtension extends Extension {
    enable() {
        this._indicator = new BudsIndicator(`${this.path}/icons`);
        Main.panel.addToStatusArea(this.uuid, this._indicator);
    }

    disable() {
        this._indicator?.destroy();
        this._indicator = null;
    }
}
