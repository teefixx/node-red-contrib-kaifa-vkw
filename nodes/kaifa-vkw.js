"use strict";
const fs = require("node:fs");
const path = require("node:path");
const createReader = require("../lib/usb-reader");
const createStatus = require("../lib/status");

const { fields, selectionError, select } = require("../lib/selection");

function listDevices() {
    const result = [];
    for (const dir of ["/dev/serial/by-id", "/dev/serial/by-path"]) {
        let entries; try { entries = fs.readdirSync(dir); } catch { continue; }
        for (const entry of entries) {
            try {
                const device = path.join(dir, entry);
                const tty = fs.realpathSync(device);
                if (!/^\/dev\/tty(?:USB|ACM)\d+$/.test(tty) || !fs.statSync(tty).isCharacterDevice()) continue;
                let usb = fs.realpathSync(`/sys/class/tty/${path.basename(tty)}/device`);
                while (usb.startsWith("/sys/") && !fs.existsSync(path.join(usb,"idVendor"))) usb = path.dirname(usb);
                if (!usb.startsWith("/sys/")) continue;
                const serial = fs.readFileSync(path.join(usb,"serial"),"utf8").trim();
                if (serial) result.push({device,serial});
            } catch { /* disconnected during enumeration */ }
        }
    }
    return result;
}
module.exports = function(RED) {
    RED.httpAdmin.get("/kaifa-vkw/devices", RED.auth.needsPermission("flows.read"), (_req,res) => res.json(listDevices()));
    function KaifaVkw(config) {
        RED.nodes.createNode(this, config);
        const node = this;
        const prefix = String(config.prefix || "KAIFA-HAUS").trim();
        const ctx = node.context().global;
        const options = config.valueOptions;
        const invalidSelection = selectionError(options, fields);
        const writeGlobals = config.writeGlobals !== false;
        const n = (v,d) => v === undefined || v === "" ? d : Number(v);
        const settings = {
            SERIAL_DEVICE: String(config.device || ""), SERIAL_USB_SERIAL: String(config.serial || ""),
            SERIAL_BAUD: n(config.baud,2400), KAIFA_KEY_HEX: String(node.credentials?.meterKey || "").trim(),
            PROBE_TIMEOUT_MS: n(config.probeMs,12000), TELEGRAM_TIMEOUT_MS: n(config.timeoutMs,15000),
            RECONNECT_MS: n(config.reconnectMs,5000), RAW_OBIS: config.rawObis === true
        };
        const freshPowerMs = n(config.freshPowerMs,15000), freshEnergyMs = n(config.freshEnergyMs,30000);
        let connected = false, active = false, closed = false, started = false, timer, powerAt, energyAt, count = 0, errors = 0;
        const display = createStatus(config, freshPowerMs, freshEnergyMs);
        let statusReady = false, lastStatus;
        function resetStatus() { statusReady = false; lastStatus = undefined; display.reset(); }
        function refreshStatus(now = Date.now()) {
            if (!active || closed || !connected || !statusReady) return;
            const status = display.render(now, diagnostic(now));
            const signature = status.fill + "|" + status.text;
            if (signature !== lastStatus) { node.status(status); lastStatus = signature; }
        }
        const validPrefix = /^[A-Za-z0-9_-]+$/.test(prefix) && !["__proto__","constructor","prototype"].includes(prefix);
        const validFresh = [freshPowerMs,freshEnergyMs].every(v => Number.isInteger(v) && v>0 && v<=2147483647);
        function write(values) {
            if (!writeGlobals || !validPrefix) return;
            const entries = Object.entries(select(values, options, "global"));
            if (!entries.length) return;
            ctx.set(entries.map(([k])=>`${prefix}.${k}`), entries.map(([,v])=>v));
        }
        function diagnostic(now = Date.now()) {
            const age = t => t === undefined || now<t ? null : (now-t)/1000;
            const ageP = age(powerAt), ageE = age(energyAt);
            return {"Info.Connected":connected, "Info.MeterFresh":connected && ageP !== null && ageE !== null && ageP*1000<=freshPowerMs && ageE*1000<=freshEnergyMs,
                "Info.AgePowerS":ageP,"Info.AgeEnergyS":ageE,"Info.TelegramCount":count,"Info.ErrorCount":errors};
        }
        function updateDiagnostics() { if (!started) return; try { write(diagnostic()); } catch(e) { node.error(`KAIFA context: ${e.message}`); } }
        const reader = createReader(node, prefix, {
            connected(value) { connected=value; if (!value) resetStatus(); updateDiagnostics(); },
            invalid() { errors++; updateDiagnostics(); },
            error(msg) { statusReady=false; lastStatus=undefined; if(msg.payload.code !== "DLMS_NICHT_LESBAR") { errors++; updateDiagnostics(); } if(!closed) node.send([null,msg]); },
            values(values, now, raw) {
                if (closed || !active) return;
                count++;
                for(const k of ["Leistung.Ein","Leistung.Aus","Bezug.gesamt","Einspeisung.gesamt"]) { if (Object.hasOwn(values,k) && (!Number.isFinite(values[k]) || values[k]<0)) delete values[k]; }
                if (Object.hasOwn(values,"Leistung.Ein") && Number.isFinite(values["Leistung.Ein"]) && values["Leistung.Ein"] >= 0) { powerAt=now; values["Info.LeistungUpdateMs"]=now; }
                if (Object.hasOwn(values,"Bezug.gesamt") && Number.isFinite(values["Bezug.gesamt"]) && values["Bezug.gesamt"] >= 0) { energyAt=now; values["Info.BezugUpdateMs"]=now; }
                // No derived net power from measurements received at different times.
                if (Number.isFinite(values["Leistung.Ein"]) && Number.isFinite(values["Leistung.Aus"])) values["Leistung.Netto"]=values["Leistung.Ein"]-values["Leistung.Aus"];
                Object.assign(values,diagnostic(now));
                write(values);
                display.capture(values, now);
                statusReady=true;
                refreshStatus(now);
                const payload = select(values, options, "output");
                if (!raw && !Object.keys(payload).length) return;
                const msg={topic:`${prefix}/werte`,payload};
                if(raw) msg.obis=raw;
                node.send([msg,null]);
            }
        });
        function start() {
            if (active || closed) return;
            if (invalidSelection || !validPrefix || !validFresh || !/^[0-9a-f]{32}$/i.test(settings.KAIFA_KEY_HEX) || !/^\/dev\/(?:tty(?:USB|ACM)\d+|serial\/by-(?:id|path)\/[^/\x00]+)$/.test(settings.SERIAL_DEVICE.trim()) || !settings.SERIAL_USB_SERIAL.trim() || ![settings.SERIAL_BAUD,settings.PROBE_TIMEOUT_MS,settings.TELEGRAM_TIMEOUT_MS,settings.RECONNECT_MS].every(v=>Number.isInteger(v)&&v>0&&v<=2147483647)) {
                const msg=invalidSelection || "Präfix, USB-Gerät, Seriennummer, AES-Schlüssel oder Freshness-Konfiguration ungültig";
                node.status({fill:"red",shape:"ring",text:"Konfiguration prüfen"});
                node.send([null,{topic:`${prefix}/fehler`,payload:{code:"KONFIG_UNGUELTIG",meldung:msg}}]); return;
            }
            started=true; active=true; connected=false; powerAt=energyAt=undefined; resetStatus(); updateDiagnostics();
            reader.start(settings);
        }
        function stop() { active=false; connected=false; reader.stop(); updateDiagnostics(); }
        node.on("input", (msg,send,done) => {
            if(msg.payload==="start") start(); else if(msg.payload==="stop") stop();
            if(done) done();
        });
        updateDiagnostics();
        node.status({fill:"grey",shape:"ring",text:"Gestoppt"});
        timer=setInterval(()=>{ if(active) { updateDiagnostics(); refreshStatus(); } },1000);
        if(config.autostart===true) setImmediate(start);
        node.on("close", (removed,done) => {
            closed=true; active=false; connected=false; clearInterval(timer); updateDiagnostics();
            reader.stop(true,done);
        });
    }
    RED.nodes.registerType("kaifa-vkw",KaifaVkw,{credentials:{meterKey:{type:"password"}}});
};
