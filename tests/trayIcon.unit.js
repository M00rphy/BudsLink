import {TrayIcon} from '../src/lib/trayIcon.js';

const tray = Object.create(TrayIcon.prototype);
tray._appId = 'io.github.maniacx.BudsLink';
let activated = 0;
tray._activate = () => activated++;

if (tray.IconName !== 'audio-headphones-symbolic' || tray.Status !== 'Active' || tray.Menu !== '/')
    throw new Error('Tray properties are incorrect');
tray.Activate();
tray.SecondaryActivate();
tray.ContextMenu();
if (activated !== 3)
    throw new Error('Tray actions did not restore the window');
