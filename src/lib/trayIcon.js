import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const PATH = '/StatusNotifierItem';
const WATCHER = 'org.kde.StatusNotifierWatcher';
const XML = `<node>
  <interface name="org.kde.StatusNotifierItem">
    <method name="Activate"><arg type="i" direction="in"/><arg type="i" direction="in"/></method>
    <method name="SecondaryActivate"><arg type="i" direction="in"/><arg type="i" direction="in"/></method>
    <method name="ContextMenu"><arg type="i" direction="in"/><arg type="i" direction="in"/></method>
    <method name="Scroll"><arg type="i" direction="in"/><arg type="s" direction="in"/></method>
    <property name="Category" type="s" access="read"/>
    <property name="Id" type="s" access="read"/>
    <property name="Title" type="s" access="read"/>
    <property name="Status" type="s" access="read"/>
    <property name="WindowId" type="u" access="read"/>
    <property name="IconName" type="s" access="read"/>
    <property name="IconPixmap" type="a(iiay)" access="read"/>
    <property name="AttentionIconName" type="s" access="read"/>
    <property name="AttentionIconPixmap" type="a(iiay)" access="read"/>
    <property name="OverlayIconName" type="s" access="read"/>
    <property name="OverlayIconPixmap" type="a(iiay)" access="read"/>
    <property name="ToolTip" type="(sa(iiay)ss)" access="read"/>
    <property name="ItemIsMenu" type="b" access="read"/>
    <property name="Menu" type="o" access="read"/>
  </interface>
</node>`;

export class TrayIcon {
    constructor(connection, appId, activate, log) {
        this._connection = connection;
        this._appId = appId;
        this._activate = activate;
        this._log = log;
        this.available = false;
        this._object = Gio.DBusExportedObject.wrapJSObject(XML, this);
        this._object.export(connection, PATH);
        this._watchId = Gio.bus_watch_name_on_connection(connection, WATCHER,
            Gio.BusNameWatcherFlags.NONE, () => {
                this._watcherPresent = true;
                this._register();
            }, () => {
                this._watcherPresent = false;
                this.available = false;
            });
    }

    get Category() { return 'ApplicationStatus'; }
    get Id() { return this._appId; }
    get Title() { return 'BudsLink'; }
    get Status() { return 'Active'; }
    get WindowId() { return 0; }
    get IconName() { return 'audio-headphones-symbolic'; }
    get IconPixmap() { return []; }
    get AttentionIconName() { return ''; }
    get AttentionIconPixmap() { return []; }
    get OverlayIconName() { return ''; }
    get OverlayIconPixmap() { return []; }
    get ToolTip() { return ['audio-headphones-symbolic', [], 'BudsLink', '']; }
    get ItemIsMenu() { return false; }
    get Menu() { return '/'; }

    Activate() { this._activate(); }
    SecondaryActivate() { this._activate(); }
    ContextMenu() { this._activate(); }
    Scroll() {}

    _register() {
        this._connection.call(WATCHER, '/StatusNotifierWatcher',
            `${WATCHER}`, 'RegisterStatusNotifierItem',
            new GLib.Variant('(s)', [this._appId]), null,
            Gio.DBusCallFlags.NONE, -1, null, (connection, result) => {
                if (!this._object || !this._watcherPresent)
                    return;
                try {
                    connection.call_finish(result);
                    this.available = true;
                } catch (e) {
                    this._log.error(e, 'Tray registration failed');
                }
            });
    }

    destroy() {
        Gio.bus_unwatch_name(this._watchId);
        this._object.unexport();
        this._object = null;
        this.available = false;
    }
}
