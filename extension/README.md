# BudsLink Panel (GNOME Shell extension)

A top-bar indicator for devices managed by BudsLink. It shows the battery
level of each connected device and lets you switch noise control
(Off / Transparency / Noise Cancellation) from the panel menu.

It talks to the running BudsLink app over its D-Bus API
(`io.github.maniacx.BudsLink`), so BudsLink must be installed. The extension
holds the service, which starts BudsLink in the background if needed.

Supports GNOME Shell 46.

## Install

```sh
cp -r "budslink-panel@nyxbyte" ~/.local/share/gnome-shell/extensions/
gnome-extensions enable budslink-panel@nyxbyte
```

Restart GNOME Shell (X11: Alt+F2, `r`; Wayland: log out and back in).

The icons in `icons/` are BudsLink's own noise-control icons.
