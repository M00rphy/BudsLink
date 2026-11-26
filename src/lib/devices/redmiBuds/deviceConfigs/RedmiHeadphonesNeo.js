'use strict';

export default {
    name: 'REDMI Headphones Neo',
    id: {
        vid: [0x2717],
        pid: [0x50F0],
    },

    // shortcut: control bytes follow existing Redmi profiles; verify against a Neo capture.
    eqPreset: {
        standard: 0x00,
        base: 0x05,
        treble: 0x06,
        voice: 0x01,
        custom: 0x0A,
    },

    noiseControl: {
        off: 0x00,
        noiseCancellation: 0x01,
        transparency: 0x02,
    },

    adaptiveNcSwitch: true,
    noiseCancellationStrength: {
        low: 0x01,
        mid: 0x00,
        high: 0x02,
    },

    albumArtIcon: 'headphone1',
    budsIcon: 'headphone1',
};
