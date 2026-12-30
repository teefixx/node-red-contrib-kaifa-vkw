"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { PassThrough } = require("node:stream");
const devices = require("../lib/usb-devices");
const createReader = require("../lib/usb-reader");

test("enumerates only USB/ACM character devices with readable USB serials", () => {
    const io = {
        readdirSync: () => ["ttyUSB3", "ttyACM0", "ttyS0", "ttyUSB4", "ttyUSB5", "ttyUSB6", "ttyUSB7"],
        lstatSync: p => ({isCharacterDevice: () => p !== "/dev/ttyUSB7"}),
        realpathSync(p) {
            if (p.includes("ttyUSB4")) throw Error("unplugged");
            return "/sys/devices/" + p.split("/")[4] + "/interface/tty";
        },
        existsSync: p => /^\/sys\/devices\/[^/]+\/idVendor$/.test(p),
        readFileSync(p) {
            if (p.includes("ttyUSB5")) throw Error("unreadable");
            if (p.includes("ttyUSB6")) return "\n";
            return p.includes("ttyUSB3") ? "ABC\n" : "XYZ\n";
        }
    };
    assert.deepEqual(devices.listDevices(io), [
        {device:"/dev/ttyUSB3",serial:"ABC"}, {device:"/dev/ttyACM0",serial:"XYZ"}
    ]);
});

function setup(t, scans) {
    const errors = [], opened = [];
    let child, retry, pending;
    t.mock.method(devices, "listDevices", () => {
        const scan = scans.shift();
        if (scan instanceof Error) throw scan;
        return scan;
    });
    const timer = global.setTimeout;
    t.mock.method(global, "setTimeout", (fn, delay, ...args) => {
        if (delay !== 5173) return timer(fn, delay, ...args);
        retry = fn;
        pending = timer(fn, delay);
        return pending;
    });
    t.mock.method(require("node:child_process"), "spawn", (_, args) => {
        opened.push([args[3],args[5]]);
        child = Object.assign(new EventEmitter(), {
            stdin:new PassThrough(), stdout:new PassThrough(), stderr:new PassThrough()
        });
        return child;
    });
    const reader = createReader({status(){}}, "TEST", {
        connected(){}, error(msg){errors.push(msg.payload.code);}
    });
    t.after(() => {reader.stop(); child?.emit("close",0);});
    reader.start({SERIAL_DEVICE:"/dev/ttyUSB0",SERIAL_USB_SERIAL:"ABC",KAIFA_KEY_HEX:"0".repeat(32),
        SERIAL_BAUD:2400,PROBE_TIMEOUT_MS:12000,TELEGRAM_TIMEOUT_MS:15000,RECONNECT_MS:5173});
    return {reader,opened,errors,disconnect(){child.emit("close",1);},retry(){clearTimeout(pending); retry();}};
}

const target = {device:"/dev/ttyUSB2",serial:"ABC"};
const other = {device:"/dev/ttyUSB0",serial:"abc"};
const moved = {device:"/dev/ttyACM5",serial:"ABC"};

test("ignores stale paths and searches again after disconnect", t => {
    const sim = setup(t, [[other,target], [other], [other,moved]]);
    assert.deepEqual(sim.opened, [[target.device,"ABC"]]);
    sim.disconnect();
    sim.retry();
    assert.equal(sim.errors.at(-1),"USB_GERAET_FEHLT");
    assert.equal(sim.opened.length,1);
    sim.retry();
    assert.deepEqual(sim.opened, [[target.device,"ABC"], [moved.device,"ABC"]]);
});

test("waits for exactly one match, recovers from scan failures and respects stop", t => {
    const sim = setup(t, [[], new Error("unavailable"), [target,moved], [target]]);
    sim.retry();
    sim.retry();
    assert.deepEqual(sim.errors, ["USB_GERAET_FEHLT","USB_SUCHE_FEHLER","USB_SERIAL_MEHRDEUTIG"]);
    assert.equal(sim.opened.length,0);
    sim.reader.stop();
    sim.retry();
    assert.equal(sim.opened.length,0);
});
