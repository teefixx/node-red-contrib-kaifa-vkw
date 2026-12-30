"use strict";

const fields = [
    "Leistung.Ein", "Leistung.Aus", "Leistung.Netto", "Leistungsfaktor",
    "Spannung.L1", "Spannung.L2", "Spannung.L3", "Strom.L1", "Strom.L2", "Strom.L3",
    "Bezug.gesamt", "Einspeisung.gesamt", "BlindenergieInduktiv_varh", "BlindenergieKapazitiv_varh",
    "Info.Datum", "Info.Uhrzeit", "Info.DatumUhrzeit", "Info.Zaehlernummer",
    "Info.LeistungUpdateMs", "Info.BezugUpdateMs", "Info.Connected", "Info.MeterFresh",
    "Info.AgePowerS", "Info.AgeEnergyS", "Info.TelegramCount", "Info.ErrorCount"
];

function selectionError(options, keys) {
    const used = {global: [], output: []};
    for (const key of keys) {
        const rule = options?.[key] || {};
        const name = String(rule.alias ?? "").trim() || key;
        if (name.split(".").some(part => !/^[a-zA-Z0-9_äöüÄÖÜß-]+$/.test(part) ||
            ["__proto__", "prototype", "constructor"].includes(part))) {
            return "Ungültiger Name für " + key;
        }
        for (const target of ["global", "output"]) {
            if (rule[target] === false) continue;
            const conflict = used[target].find(other => other === name || (target === "global" &&
                (other.startsWith(name + ".") || name.startsWith(other + "."))));
            if (conflict) return (target === "global" ? "Global" : "Ausgang 1") +
                " – Namenskonflikt zwischen " + conflict + " und " + name;
            used[target].push(name);
        }
    }
    return "";
}

function select(values, options, target) {
    return Object.fromEntries(Object.entries(values)
        .filter(([key]) => options?.[key]?.[target] !== false)
        .map(([key, value]) => [String(options?.[key]?.alias ?? "").trim() || key, value]));
}

module.exports = { fields, selectionError, select };
