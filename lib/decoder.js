"use strict";
const kaifaCrypto = require("node:crypto");
const clockCode = "0000010000ff";
const meterNumberCode = "0000600100ff";
// Ein Divisor kennzeichnet die numerischen Felder des bisherigen MQTT-Flows.
const registers = {
    "0100200700ff": ["Spannung.L1", 1],
    "0100340700ff": ["Spannung.L2", 1],
    "0100480700ff": ["Spannung.L3", 1],
    "01001f0700ff": ["Strom.L1", 1],
    "0100330700ff": ["Strom.L2", 1],
    "0100470700ff": ["Strom.L3", 1],
    "0100010700ff": ["Leistung.Ein", 1],
    "0100020700ff": ["Leistung.Aus", 1],
    "0100010800ff": ["Bezug.gesamt", 1000],
    "0100020800ff": ["Einspeisung.gesamt", 1000],
    "0100030800ff": ["BlindenergieInduktiv_varh"],
    "0100040800ff": ["BlindenergieKapazitiv_varh"],
    "01000d0700ff": ["Leistungsfaktor"]
};

const dataTypes = {
    0: "null-data", 1: "array", 2: "structure", 3: "boolean", 4: "bit-string",
    5: "double-long", 6: "double-long-unsigned", 9: "octet-string", 10: "visible-string",
    12: "utf8-string", 13: "bcd", 15: "integer", 16: "long", 17: "unsigned",
    18: "long-unsigned", 19: "compact-array", 20: "long64", 21: "long64-unsigned",
    22: "enum", 23: "float32", 24: "float64", 25: "date-time", 26: "date", 27: "time",
    28: "delta-integer", 29: "delta-long", 30: "delta-double-long", 31: "delta-unsigned",
    32: "delta-long-unsigned", 33: "delta-double-long-unsigned"
};
const numericReaders = {
    5: [4, "readInt32BE"], 6: [4, "readUInt32BE"],
    15: [1, "readInt8"], 16: [2, "readInt16BE"], 17: [1, "readUInt8"], 18: [2, "readUInt16BE"],
    20: [8, "readBigInt64BE"], 21: [8, "readBigUInt64BE"], 22: [1, "readUInt8"],
    23: [4, "readFloatBE"], 24: [8, "readDoubleBE"],
    28: [1, "readInt8"], 29: [2, "readInt16BE"], 30: [4, "readInt32BE"],
    31: [1, "readUInt8"], 32: [2, "readUInt16BE"], 33: [4, "readUInt32BE"]
};
class Reader {
    constructor(bytes, budget = { items: 16000 }) {
        this.bytes = bytes;
        this.position = 0;
        this.budget = budget;
    }
    get remaining() {
        return this.bytes.length - this.position;
    }
    take(size) {
        if (size > this.remaining) throw new Error("DLMS-Daten unvollständig");
        const start = this.position;
        this.position += size;
        return this.bytes.subarray(start, this.position);
    }
    byte() {
        return this.take(1)[0];
    }
    length() {
        const first = this.byte();
        if (first < 128) return first;
        const count = first & 127;
        if (count < 1 || count > 4) throw new Error("Ungültige DLMS-Längenangabe");
        return this.take(count).readUIntBE(0, count);
    }
    visit(depth) {
        this.budget.items--;
        if (depth > 24 || this.budget.items < 0) throw new Error("DLMS-Datenstruktur zu groß");
    }
}

// In einem Compact Array stehen die Typen einmal vor den ungetaggten Werten.
function readTypeDescription(reader, depth) {
    reader.visit(depth);
    const type = reader.byte();
    if (!dataTypes[type] || type === 19) throw new Error("Unbekannter Compact-Array-Typ " + type);
    if (type === 1) {
        const count = reader.take(2).readUInt16BE(0);
        return { type, count, element: readTypeDescription(reader, depth + 1) };
    }
    if (type === 2) {
        const count = reader.length();
        if (count > reader.remaining) throw new Error("Compact-Array-Typbeschreibung unvollständig");
        const fields = [];
        for (let i = 0; i < count; i++) fields.push(readTypeDescription(reader, depth + 1));
        return { type, fields };
    }
    return { type };
}

function readValue(reader, depth = 0, description) {
    reader.visit(depth);
    const type = description ? description.type : reader.byte();
    const number = numericReaders[type];
    if (number) {
        const [width, method] = number;
        return { type, value: reader.take(width)[method](0) };
    }

    switch (type) {
        case 0: return { type, value: null };
        case 1:
        case 2: {
            const count = description
                ? (type === 1 ? description.count : description.fields.length)
                : reader.length();
            if (!description && count > reader.remaining) throw new Error("DLMS-Struktur unvollständig");
            const value = [];
            for (let i = 0; i < count; i++) {
                const field = description ? (type === 1 ? description.element : description.fields[i]) : undefined;
                value.push(readValue(reader, depth + 1, field));
            }
            return { type, value };
        }
        case 3: return { type, value: reader.byte() !== 0 };
        case 4: {
            const length = reader.length();
            const bytes = reader.take(Math.ceil(length / 8));
            const value = Array.from(bytes, byte => byte.toString(2).padStart(8, "0")).join("").slice(0, length);
            return { type, value };
        }
        case 9:
        case 10:
        case 12: return { type, value: reader.take(reader.length()) };
        case 13: return { type, value: reader.byte() };
        case 19: {
            const schema = readTypeDescription(reader, depth + 1);
            const packed = new Reader(reader.take(reader.length()), reader.budget);
            const rows = [];
            while (packed.remaining > 0) {
                const before = packed.remaining;
                rows.push(readValue(packed, depth + 1, schema));
                if (packed.remaining === before) throw new Error("Compact-Array-Zeile ohne Daten");
            }
            return { type, value: rows };
        }
        case 25: return { type, value: reader.take(12) };
        case 26: return { type, value: reader.take(5) };
        case 27: return { type, value: reader.take(4) };
        default: throw new Error("Nicht unterstützter DLMS-Datentyp 0x" + type.toString(16) +
            " bei Nutzdatenbyte " + reader.position);
    }
}

const two = value => String(value).padStart(2, "0");

function calendarDate(bytes) {
    const year = bytes.readUInt16BE(0);
    const month = bytes[2];
    const day = bytes[3];
    if (year < 1 || year > 9999 || month < 1 || month > 12 || day < 1 || day > 31) return;
    return String(year).padStart(4, "0") + "-" + two(month) + "-" + two(day);
}

function clockTime(bytes) {
    const [hour, minute, second, hundredths] = bytes;
    if (hour > 23 || minute > 59 || second > 59) return;
    const time = two(hour) + ":" + two(minute) + ":" + two(second);
    return hundredths > 0 && hundredths <= 99 ? time + "." + two(hundredths) : time;
}

function addClockFields(values, bytes) {
    const date = calendarDate(bytes);
    const time = clockTime(bytes.subarray(5, 9));
    if (!date || !time) return;

    const offset = -bytes.readInt16BE(9);
    let timeZone = "";
    if (Math.abs(offset) <= 720) {
        const minutes = Math.abs(offset);
        timeZone = offset === 0 ? "Z"
            : (offset < 0 ? "-" : "+") + two(Math.floor(minutes / 60)) + ":" + two(minutes % 60);
    }
    values["Info.Datum"] = date;
    values["Info.Uhrzeit"] = time.slice(0, 8);
    values["Info.DatumUhrzeit"] = date + "T" + time + timeZone;
}

function exactDecimal(integer, scale) {
    const negative = integer < 0n;
    const digits = (negative ? -integer : integer).toString();
    if (scale >= 0) return (negative ? "-" : "") + digits + "0".repeat(scale);
    const precision = -scale;
    const padded = digits.padStart(precision + 1, "0");
    return (negative ? "-" : "") + padded.slice(0, -precision) + "." + padded.slice(-precision);
}

function scaleValue(value, scale) {
    const number = Number(value);
    const scaled = scale < 0 ? number / 10 ** -scale : number * 10 ** scale;
    if (typeof value === "bigint" && !Number.isSafeInteger(number)) return exactDecimal(value, scale);
    if (Number.isInteger(number) && scale > 0 && !Number.isSafeInteger(scaled)) {
        return exactDecimal(BigInt(value), scale);
    }
    return Number.isFinite(scaled) ? scaled : String(scaled);
}

function obisBytes(field) {
    if (field?.type === 9 && field.value.length === 6) return field.value;
}

function isGroup(field) {
    return field.type === 1 || field.type === 2 || field.type === 19;
}

function hasObisLabel(field) {
    return field?.type === 2 && field.value.length >= 2 && obisBytes(field.value[0]);
}

function scalerUnit(field) {
    if (field?.type === 2 && field.value.length === 2 &&
        field.value[0].type === 15 && field.value[1].type === 22) return field.value;
}

function rawValue(field) {
    if (Buffer.isBuffer(field.value)) return field.value.toString("hex");
    if (typeof field.value === "bigint") return field.value.toString();
    if (Array.isArray(field.value)) return field.value.map(rawValue);
    return field.value;
}

function addReading(bytes, data, attributes, values, raw) {
    const code = bytes.toString("hex");
    if (raw) {
        const scale = scalerUnit(attributes[0]);
        const id = `${bytes[0]}-${bytes[1]}:${bytes[2]}.${bytes[3]}.${bytes[4]}*${bytes[5]}`;
        raw[id] = { type: dataTypes[data.type] || data.type, value: rawValue(data) };
        if (scale) { raw[id].scaler = scale[0].value; raw[id].unit = scale[1].value; }
    }
    if (code === clockCode) {
        if ((data.type === 9 || data.type === 25) && data.value.length === 12) {
            addClockFields(values, data.value);
        }
        return;
    }
    if (code === meterNumberCode) {
        if ([9, 10, 12].includes(data.type)) values["Info.Zaehlernummer"] = data.value.toString("utf8");
        return;
    }

    const register = registers[code];
    if (!register || (typeof data.value !== "number" && typeof data.value !== "bigint")) return;
    const [path, divisor] = register;
    const scaler = scalerUnit(attributes[0])?.[0].value ?? 0;
    const scaled = scaleValue(data.value, scaler);
    const measurement = divisor === undefined ? scaled : Number(scaled) / divisor;
    if (Number.isFinite(Number(measurement))) values[path] = measurement;
}

function collectReadings(items, values, raw) {
    for (let i = 0; i < items.length; i++) {
        const current = items[i];
        const label = obisBytes(current);
        const next = items[i + 1];

        if (hasObisLabel(current)) {
            const [code, data, ...attributes] = current.value;
            addReading(code.value, data, attributes, values, raw);
        } else if (label && next && !hasObisLabel(next) && (label[5] === 255 || !obisBytes(next))) {
            const scale = scalerUnit(items[i + 2]);
            const hasScale = scale && (typeof next.value === "number" || typeof next.value === "bigint");
            addReading(label, next, hasScale ? [items[i + 2]] : [], values, raw);
            i += hasScale ? 2 : 1;
        } else if (isGroup(current)) {
            collectReadings(current.value, values, raw);
        }
    }
}

function decodeValues(plaintext, raw) {
    const reader = new Reader(plaintext);
    if (reader.byte() !== 0x0f) throw new Error("Keine DLMS-DataNotification. Zählerschlüssel prüfen.");
    reader.take(4); // Long-Invoke-Id and Priority
    const headerTimeLength = reader.byte();
    if (headerTimeLength !== 0 && headerTimeLength !== 12) throw new Error("Ungültige DLMS-Zeitangabe");
    const headerTime = reader.take(headerTimeLength);
    const body = readValue(reader);
    if (reader.remaining !== 0) throw new Error("Zusätzliche Bytes nach DLMS-Nachrichtenkörper");

    const values = {};
    if (headerTime.length) addClockFields(values, headerTime);
    collectReadings(isGroup(body) ? body.value : [body], values, raw);
    if (!Object.keys(values).length) throw new Error("Keine passenden Zählerdaten im Telegramm");
    return values;
}

function decrypt(apdu, key) {
    const reader = new Reader(apdu);
    if (reader.byte() !== 0xdb || reader.byte() !== 8) throw new Error("Ungültiger DLMS-Ciphering-Header");
    const systemTitle = reader.take(8);
    if (reader.length() !== reader.remaining) throw new Error("DLMS-Nachrichtenlänge stimmt nicht");
    const security = reader.byte();
    if (security !== 0x20 && security !== 0x21) {
        throw new Error("Nicht unterstütztes DLMS-Sicherheitsprofil 0x" + security.toString(16));
    }
    // DLMS encryption-only: GCM-Nutzdaten beginnen bei nonce || 00000002.
    // In diesen Telegrammen ist kein GCM-Authentifizierungs-Tag vorhanden.
    const invocationCounter = reader.take(4);
    const counterBlock = Buffer.concat([systemTitle, invocationCounter, Buffer.from([0, 0, 0, 2])]);
    const decipher = kaifaCrypto.createDecipheriv("aes-128-ctr", key, counterBlock);
    return Buffer.concat([decipher.update(reader.take(reader.remaining)), decipher.final()]);
}


module.exports = { decodeValues, decrypt };
