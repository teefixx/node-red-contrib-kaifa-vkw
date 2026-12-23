"use strict";

// Only the status uses this cache. Outputs and global context remain unchanged.
module.exports = function createStatus(config, freshPowerMs, freshEnergyMs) {
    const defaults = {statusPower:true, statusVoltage:false, statusCurrent:false, statusImport:true, statusExport:false, statusAge:true, statusCounters:false};
    const enabled = name => config[name] === undefined ? defaults[name] : config[name] === true;
    const groups = {
        statusPower: ["Leistung.Netto"],
        statusVoltage: ["Spannung.L1", "Spannung.L2", "Spannung.L3"],
        statusCurrent: ["Strom.L1", "Strom.L2", "Strom.L3"],
        statusImport: ["Bezug.gesamt"],
        statusExport: ["Einspeisung.gesamt"]
    };
    let cache = {};
    function reset() { cache = {}; }
    function capture(values, now) {
        for (const [name, keys] of Object.entries(groups)) {
            const data = keys.map(key => values[key]);
            // Never combine different telegrams into a phase group or net power.
            if (data.every(Number.isFinite)) cache[name] = {data, at:now};
        }
    }
    function render(now, diag) {
        const parts = [];
        let stale = diag["Info.MeterFresh"] !== true;
        function add(name, maxAge, format, missing) {
            if (!enabled(name)) return;
            const entry = cache[name];
            if (!entry) { stale = true; parts.push(missing); return; }
            const expired = now < entry.at || now - entry.at > maxAge;
            stale = stale || expired;
            parts.push(format(entry.data) + (expired ? " (alt)" : ""));
        }
        add("statusPower", freshPowerMs, ([v]) => (v < 0 ? "Einspeisung " : "Bezug ") + Math.round(Math.abs(v)) + " W", "Leistung —");
        add("statusVoltage", freshPowerMs, v => "U " + v.map(x=>x.toFixed(1)).join("/") + " V", "U —");
        add("statusCurrent", freshPowerMs, v => "I " + v.map(x=>x.toFixed(2)).join("/") + " A", "I —");
        add("statusImport", freshEnergyMs, ([v]) => "↓ " + v.toFixed(3) + " kWh", "↓ — kWh");
        add("statusExport", freshEnergyMs, ([v]) => "↑ " + v.toFixed(3) + " kWh", "↑ — kWh");
        if (enabled("statusAge")) {
            const age = v => Number.isFinite(v) && v >= 0 ? v.toFixed(1) : "—";
            parts.push("Alter " + age(diag["Info.AgePowerS"]) + "/" + age(diag["Info.AgeEnergyS"]) + " s");
        }
        if (enabled("statusCounters")) parts.push("T " + diag["Info.TelegramCount"] + " / F " + diag["Info.ErrorCount"]);
        return {fill:stale ? "yellow" : "green", shape:stale ? "ring" : "dot", text:parts.join(" | ") || "Empfängt"};
    }
    return {reset,capture,render};
};
