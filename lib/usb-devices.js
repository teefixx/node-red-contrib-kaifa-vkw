"use strict";
const fs = require("node:fs");
const path = require("node:path");

// Enumerate physical tty entries once, regardless of how many udev aliases exist.
function listDevices(io = fs) {
    const devices = [];
    for (const tty of io.readdirSync("/dev")) {
        if (!/^tty(?:USB|ACM)\d+$/.test(tty)) continue;
        const device = "/dev/" + tty;
        try {
            if (!io.lstatSync(device).isCharacterDevice()) continue;
            let usb = io.realpathSync("/sys/class/tty/" + tty + "/device");
            while (usb.startsWith("/sys/") && !io.existsSync(path.join(usb, "idVendor"))) {
                usb = path.dirname(usb);
            }
            if (!usb.startsWith("/sys/")) continue;
            const serial = io.readFileSync(path.join(usb, "serial"), "utf8").trim();
            if (serial) devices.push({ device, serial });
        } catch {
            // A device can disappear during enumeration or lack a readable serial.
        }
    }
    return devices;
}

module.exports = { listDevices };
