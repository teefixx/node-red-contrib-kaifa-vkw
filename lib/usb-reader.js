"use strict";
const usbDevices = require("./usb-devices");
const kaifaProcess = require("node:child_process");
const kaifaCrypto = require("node:crypto");
const { decodeValues, decrypt } = require("./decoder");

module.exports = function createReader(node, prefix, hooks) {
    let settings;
    let running = false;
    let connection;
    let retryTimer;
    let lastDiagnostic;
    let closeWaiters = [];

    function report(code, meldung, { link, detail, hinweis, pruefungen, retry = false } = {}) {
        const payload = { code, meldung };
        if (link) payload.quelle = "USB";
        if (link && link.device && !pruefungen) payload.geraet = link.device;
        if (detail) payload.detail = detail;
        if (hinweis) payload.hinweis = hinweis;
        if (pruefungen) payload.pruefungen = pruefungen;
        if (retry) payload.neuverbindungNachMs = link.config.RECONNECT_MS;
        const token = JSON.stringify([code, payload.geraet, detail,
            pruefungen?.map(item => [item.geraet, item.code, item.detail])]);
        node.status({ fill: "red", shape: "ring", text: meldung });
        if (token === lastDiagnostic) return;
        lastDiagnostic = token;
        hooks.error({ topic: prefix + "/fehler", payload });
    }

    function classifyDeviceFailure(link, stderr, exitCode) {
        const result = { geraet: link.device, ...link.probe };
        if (stderr) {
            result.detail = stderr;
            if (/permission denied|operation not permitted/i.test(stderr)) {
                result.code = "USB_KEINE_LESERECHTE";
                result.hinweis = "Das Venus-OS-Konto nodered benötigt Lesezugriff auf dieses Gerät.";
            } else if (/bereits geöffnet|device or resource busy/i.test(stderr)) {
                result.code = "USB_BELEGT";
                result.hinweis = "Prüfen, ob ein anderer Leser oder Victrons serial-starter den Anschluss belegt.";
            } else if (/USB-Seriennummer stimmt nicht/i.test(stderr)) {
                result.code = "USB_FALSCHER_ADAPTER";
                result.hinweis = "USB-Serial prüfen. Die Node sucht den Adapter erneut.";
            } else if (/no such file|no such device|USB-Gerät fehlt/i.test(stderr)) {
                result.code = "USB_GERAET_FEHLT";
                result.hinweis = "USB-Verbindung und USB-Serial prüfen.";
            } else {
                result.code = "USB_LESEFEHLER";
                result.hinweis = "Die Prozessausgabe enthält den Fehler beim Öffnen, Konfigurieren oder Lesen.";
            }
        } else if (link.candidateError) {
            result.code = "DLMS_NICHT_LESBAR";
            result.detail = link.candidateError;
            result.hinweis = "Zählerschlüssel und Telegrammformat prüfen.";
        } else if (exitCode) {
            result.code = "USB_PROZESS_BEENDET";
            result.detail = "Lokaler Leseprozess mit Exit " + exitCode + " beendet.";
        } else if (result.bytes === 0) {
            result.code = "USB_KEINE_DATEN";
            result.hinweis = "Verkabelung und Freischaltung der M-Bus-Kundenschnittstelle prüfen.";
        } else {
            result.code = result.mbusRahmen ? "MBUS_UNVOLLSTAENDIG" : "MBUS_KEINE_GUELTIGEN_RAHMEN";
            result.hinweis = "Gerät und serielle Einstellungen prüfen.";
        }
        return result;
    }

    function publish(values, receivedAt, raw) {
        hooks.values(values, receivedAt, raw);
    }

    function receive(link, chunk) {
        link.probe.bytes += chunk.length;
        link.buffer = Buffer.concat([link.buffer, chunk]);

        // Ein USB-Chunk kann ein Teilstück oder mehrere M-Bus-Rahmen enthalten.
        while (link.buffer.length > 0) {
            const start = link.buffer.indexOf(0x68);
            if (start < 0) {
                link.buffer = Buffer.alloc(0);
                return;
            }
            link.buffer = link.buffer.subarray(start);
            if (link.buffer.length < 4) return;

            const length = link.buffer[1];
            if (length < 6 || link.buffer[2] !== length || link.buffer[3] !== 0x68) {
                link.buffer = link.buffer.subarray(1);
                continue;
            }
            const frameLength = length + 6;
            if (link.buffer.length < frameLength) return;

            const frame = link.buffer.subarray(0, frameLength);
            let checksum = 0;
            for (let i = 4; i < frame.length - 2; i++) checksum += frame[i];
            if (frame[frame.length - 1] !== 0x16 || frame[frame.length - 2] !== (checksum & 0xff)) {
                link.probe.fehlerhafteRahmen++;
                hooks.invalid();
                link.fragments = [];
                link.buffer = link.buffer.subarray(1);
                continue;
            }
            link.buffer = link.buffer.subarray(frameLength);

            const control = frame[6];
            if ((frame[4] & 0xdf) !== 0x53 || frame[5] !== 0xff ||
                (control & 0xe0) !== 0 || frame[7] !== 1 || frame[8] !== 0x67) {
                link.fragments = [];
                continue;
            }
            link.probe.mbusRahmen++;
            const number = control & 0x0f;
            if (number === 0) link.fragments = [];
            if (number !== link.fragments.length) {
                link.fragments = [];
                continue;
            }
            link.fragments.push(frame.subarray(9, frame.length - 2));
            if ((control & 0x10) === 0) continue;

            link.probe.telegramme++;
            const apdu = Buffer.concat(link.fragments);
            link.fragments = [];
            let values;
            const raw = link.config.RAW_OBIS ? {} : undefined;
            try {
                values = decodeValues(decrypt(apdu, link.meterKey), raw);
            } catch (error) {
                link.candidateError = error.message;
                hooks.invalid();
                if (link.receivedTelegram) report("DLMS_NICHT_LESBAR", "Telegramm nicht lesbar", {
                    link, detail: error.message, hinweis: "Zählerschlüssel und Telegrammformat prüfen."
                });
                continue;
            }
            link.receivedTelegram = true;
            hooks.connected(true);
            link.candidateError = "";
            armIdleTimer(link);
            try {
                publish(values, Date.now(), raw);

                lastDiagnostic = undefined;
            } catch (error) {
                report("KONTEXT_FEHLER", "Globale Werte konnten nicht geschrieben werden", { link, detail: error.message });
            }
        }
    }

    // FD 3 hält das USB-Gerät offen. Stop schließt stdin und löst die Aufräumroutine aus.
    const readCommand = [
        "export LC_ALL=C",
        "device=$(readlink -f \"$1\") || device=''",
        "baud=$2",
        "expected_serial=$3",
        "[ -c \"$device\" ] || { printf '%s\\n' 'USB-Gerät fehlt oder ist kein Zeichengerät' >&2; exit 1; }",
        "usb=$(readlink -f \"/sys/class/tty/${device##*/}/device\") || usb=''",
        "while [ \"${usb#/sys/}\" != \"$usb\" ] && [ ! -r \"$usb/idVendor\" ]; do usb=${usb%/*}; done",
        "if [ \"${usb#/sys/}\" = \"$usb\" ] || [ ! -r \"$usb/serial\" ] || ! IFS= read -r serial < \"$usb/serial\" || [ \"$serial\" != \"$expected_serial\" ]; then",
        "    printf '%s\\n' 'USB-Seriennummer stimmt nicht oder konnte nicht gelesen werden' >&2; exit 1",
        "fi",
        "command -v stty >/dev/null 2>&1 || { printf '%s\\n' 'stty fehlt auf Venus OS' >&2; exit 127; }",
        "if command -v fuser >/dev/null 2>&1 && fuser \"$device\" >/dev/null 2>&1; then",
        "    printf '%s\\n' 'USB-Gerät bereits geöffnet' >&2; exit 1",
        "fi",
        "exec 3< \"$device\" || exit 1",
        "original=$(stty -g <&3) || exit 1",
        "reader=''",
        "trap 'if [ -n \"$reader\" ]; then kill \"$reader\" 2>/dev/null; wait \"$reader\" 2>/dev/null; fi; stty \"$original\" <&3' 0",
        "trap 'exit 0' HUP INT TERM",
        "stty raw -echo \"$baud\" cs8 parenb -parodd -cstopb -ixon -ixoff -crtscts clocal cread <&3 || exit 1",
        "cat <&3 &",
        "reader=$!",
        "IFS= read -r stop || :"
    ].join("\n");

    function scheduleReconnect() {
        connection = undefined;
        hooks.connected(false);
        if (!running || retryTimer !== undefined) return;
        retryTimer = setTimeout(() => {
            retryTimer = undefined;
            connectAdapter();
        }, settings.RECONNECT_MS);
    }

    function connectAdapter() {
        if (!running || connection) return;
        const link = { config: settings, meterKey: settings.meterKey };
        let matches;
        try {
            matches = usbDevices.listDevices().filter(item => item.serial === settings.SERIAL_USB_SERIAL);
        } catch (error) {
            report("USB_SUCHE_FEHLER", "USB-Geräteliste nicht verfügbar", {
                link, detail: error.message, retry: true
            });
            scheduleReconnect();
            return;
        }
        if (matches.length !== 1) {
            const duplicate = matches.length > 1;
            report(duplicate ? "USB_SERIAL_MEHRDEUTIG" : "USB_GERAET_FEHLT",
                duplicate ? "USB-Serial mehrfach gefunden" : "USB-Adapter nicht gefunden", {
                    link, retry: true,
                    hinweis: duplicate ? "Mehrere Anschlüsse mit derselben USB-Serial. Nur einen passenden Anschluss bereitstellen."
                        : "USB-Serial, Verbindung und Leserechte prüfen."
                });
            scheduleReconnect();
            return;
        }
        link.device = matches[0].device;
        connection = link;
        openReader(link);
    }

    function closeReader(link, immediate = false) {
        clearTimeout(link.idleTimer);
        if (!link.closing) {
            link.closing = true;
            link.child.stdin.end();
            hooks.connected(false);
        }
        if (immediate) {
            clearTimeout(link.closeTimer);
            link.child.kill("SIGTERM");
        } else if (link.closeTimer === undefined) {
            link.closeTimer = setTimeout(() => link.child?.kill("SIGTERM"), 1500);
        }
    }

    function armIdleTimer(link) {
        clearTimeout(link.idleTimer);
        const wait = link.receivedTelegram ? link.config.TELEGRAM_TIMEOUT_MS : link.config.PROBE_TIMEOUT_MS;
        link.idleTimer = setTimeout(() => {
            if (connection !== link || link.closing) return;
            if (link.receivedTelegram) {
                report("KAIFA_TELEGRAMM_TIMEOUT", "Keine neuen KAIFA-Telegramme", {
                    link, hinweis: "USB- und M-Bus-Verbindung prüfen. Der Adapter wird erneut gesucht.", retry: true
                });
                link.timeoutReported = true;
            }
            closeReader(link);
        }, wait);
    }

    function openReader(link) {
        link.buffer = Buffer.alloc(0);
        link.fragments = [];
        link.receivedTelegram = false;
        link.candidateError = "";
        link.probe = { bytes: 0, mbusRahmen: 0, telegramme: 0, fehlerhafteRahmen: 0 };
        link.closing = false;
        link.timeoutReported = false;
        node.status({ fill: "yellow", shape: "ring", text: "Prüft " + link.device });

        let child;
        try {
            child = kaifaProcess.spawn("/bin/sh", ["-c", readCommand, "kaifa-usb", link.device,
                String(link.config.SERIAL_BAUD), link.config.SERIAL_USB_SERIAL], {
                stdio: ["pipe", "pipe", "pipe"]
            });
        } catch (error) {
            report("USB_PROZESS_FEHLER", "Lokaler USB-Leser konnte nicht starten", {
                link, detail: error.message, retry: true
            });
            scheduleReconnect();
            return;
        }

        link.child = child;
        let stderr = "";
        let processError = "";
        child.on("error", error => { processError = error.message; });
        child.stdin.on("error", error => {
            if (!link.closing && error.code !== "EPIPE") processError = error.message;
        });
        child.stderr.on("data", chunk => {
            stderr = (stderr + chunk.toString("utf8")).slice(-500);
        });
        child.stdout.on("data", chunk => {
            if (connection === link && link.child === child && !link.closing) receive(link, chunk);
        });
        child.once("close", (code, signal) => {
            if (connection !== link || link.child !== child) return;
            clearTimeout(link.idleTimer);
            clearTimeout(link.closeTimer);
            link.idleTimer = undefined;
            link.closeTimer = undefined;
            link.child = undefined;

            if (!running || link.cancelled) {
                connection = undefined;
                hooks.connected(false);
                const waiters = closeWaiters.splice(0);
                waiters.forEach(done => done());
                if (running) connectAdapter();
                else node.status({ fill: "grey", shape: "ring", text: "Gestoppt" });
                return;
            }
            const detail = stderr.trim() || processError || (signal ? "Signal " + signal : "");
            if (!link.receivedTelegram) {
                const failure = classifyDeviceFailure(link, detail, code);
                report("KAIFA_ADAPTER_NICHT_ERKANNT", "Kein gültiges Telegramm vom KAIFA-Adapter", {
                    link, pruefungen: [failure], hinweis: failure.hinweis, retry: true
                });
                scheduleReconnect();
                return;
            }
            if (!link.timeoutReported) {
                report("USB_DATENSTROM_BEENDET", "Lokaler USB-Lesestrom beendet", {
                    link, detail: detail || (code ? "Exit " + code : undefined),
                    hinweis: "USB-Verbindung prüfen. Der Adapter wird erneut gesucht.", retry: true
                });
            }
            scheduleReconnect();
        });
        armIdleTimer(link);
    }

    function start(config) {
        if (running) return;
        lastDiagnostic = undefined;
        if (typeof kaifaCrypto === "undefined" || typeof kaifaCrypto?.createDecipheriv !== "function" ||
            typeof kaifaProcess === "undefined" || typeof kaifaProcess?.spawn !== "function") {
            report("KONFIG_MODULE", "Node.js-Module im Function-Node fehlen", {
                hinweis: "Im Setup crypto als kaifaCrypto und child_process als kaifaProcess eintragen."
            });
            return;
        }
        if (!/^[a-f0-9]{32}$/i.test(config.KAIFA_KEY_HEX)) {
            report("KONFIG_KAIFA_KEY", "KAIFA_KEY_HEX ist ungültig", { hinweis: "Den Zählerschlüssel mit 32 Hexzeichen eintragen." });
            return;
        }
        const serial = String(config.SERIAL_USB_SERIAL || "").trim();
        if (!serial) {
            report("KONFIG_USB_GERAET", "USB-Serial fehlt", {
                hinweis: "Die Seriennummer des USB-Adapters eintragen."
            });
            return;
        }
        if (!Number.isInteger(config.SERIAL_BAUD) || config.SERIAL_BAUD <= 0 ||
            ![config.RECONNECT_MS, config.PROBE_TIMEOUT_MS, config.TELEGRAM_TIMEOUT_MS]
                .every(value => Number.isInteger(value) && value > 0 && value <= 2147483647)) {
            report("KONFIG_ZEITEN", "Baudrate oder Wartezeiten sind ungültig");
            return;
        }
        settings = { ...config, SERIAL_USB_SERIAL: serial,
            meterKey: Buffer.from(config.KAIFA_KEY_HEX, "hex") };
        running = true;
        if (connection?.child) node.status({ fill: "yellow", shape: "ring", text: "Wartet auf USB-Freigabe" });
        else connectAdapter();
    }

    function stop(silent = false, done) {
        running = false;
        settings = undefined;
        clearTimeout(retryTimer);
        retryTimer = undefined;
        const link = connection;
        if (link?.child) {
            link.cancelled = true;
            closeReader(link);
        }
        hooks.connected(false);
        if (link?.child && done) closeWaiters.push(done);
        if (!link?.child) { connection = undefined; if (done) done(); }
        if (!silent) node.status({ fill: "grey", shape: "ring", text: link?.child ? "Gibt USB-Port frei" : "Gestoppt" });
    }

    return { start, stop };
};
