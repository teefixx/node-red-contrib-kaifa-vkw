# node-red-contrib-kaifa-vkw

Node-RED-Node für KAIFA MA309 (Vorarlberg Netz), USB-M-Bus, DLMS. Version 0.2.0 mit konfigurierbarer Statusanzeige und integriertem Handbuch. Aus dem vorhandenen KAIFA-HAUS-Function-Node abgeleitet; keine externe npm-Abhängigkeit. Linux/Venus OS, Node.js >=18 und Node-RED >=3.0 vorausgesetzt. Kompatibilität mit dem konkret installierten Runtime-Stand und mit dem physischen Zähler muss noch geprüft werden.

## Installation und Wechsel

1. Flows **und** Credentials sichern. Die vorhandene udev-Regel für den M-Bus-Adapter und die Ausnahme von Victron `serial-starter` beibehalten. Der Node-RED-Dienst benötigt Zugriff auf das Zeichengerät sowie `/bin/sh`, `readlink`, `stty` und `cat`; `fuser` wird genutzt, falls vorhanden. Der Adapter muss ein passender M-Bus-Pegelwandler sein.
2. Das Paket `node-red-contrib-kaifa-vkw-0.2.0.tgz` in Node-RED über Menü → Palette verwalten → Installieren → Paket hochladen installieren, sofern die Upload-Funktion vorhanden und erlaubt ist. Alternativ als Node-RED-Dienstbenutzer in dessen userDir `npm install /dauerhafter/pfad/node-red-contrib-kaifa-vkw-0.2.0.tgz` ausführen; ggf. Node-RED kontrolliert neu starten. Auf Venus OS ist der userDir installationsabhängig (häufig `/data/home/nodered/.node-red`). Nicht global installieren. Kein Git-Clone erforderlich.
3. Node `KAIFA VKW` aus der Kategorie input auf die Arbeitsfläche ziehen. USB-Adapter auswählen oder Gerätepfad und dessen USB-Seriennummer manuell eingeben. Standard 2400 Baud, 8E1. Den individuellen 128-Bit-Zählerschlüssel als 32 Hexzeichen im Passwortfeld eintragen. Node-RED speichert ihn als Credential, nicht in der normalen Flow-Konfiguration; sichere Credentials-Einstellungen und Backups separat verwalten.
4. Zunächst Autostart deaktiviert lassen. Für parallele Konfigurationsprüfung einen anderen globalen Präfix wählen oder globale Ausgabe deaktivieren; es darf **nie** gleichzeitig ein zweiter Leser am selben USB-Port laufen. Vor dem Start der neuen Node die alte Function stoppen und ihren automatischen Start deaktivieren. Sicherstellen, dass der USB-Port freigegeben ist. Beim Wechsel die Auswirkungen auf die abhängige Leistungsregelung berücksichtigen.
5. Für die vorhandenen Flows `KAIFA-HAUS` als Präfix und globale Ausgabe aktiviert lassen. Ausgang 1 und 2 zunächst an Debug-Nodes anschliessen, Deploy, `msg.payload = "start"` senden. Prüfen: Messwerte, Einheiten, Zeitstempel, Zählerstand, Aktualität und Reaktion beim Trennen des Adapters. Erst danach Autostart aktivieren und die alte Function deaktiviert lassen. Bei Fehlern die neue Node stoppen/deaktivieren, den Port freigeben lassen und die alte wieder starten.

Bei vorhandenem öffentlichen GitHub-Repository kann später direkt ein gepinnter Release-Tarball installiert werden, z. B. `npm install https://github.com/OWNER/REPO/archive/refs/tags/v0.2.0.tar.gz` (Tag muss tatsächlich existieren). Für private Repositories stattdessen ein heruntergeladenes npm-Tarball-Paket verwenden. Keine Zugangsdaten in URLs einbetten. Updates zunächst offline testen; ein Neustart des produktiven Dienstes ist nur nach Freigabe vorzunehmen.

## Konfiguration

- Geräteauswahl über `/dev/serial/by-id` oder `/dev/serial/by-path`; ein manueller `/dev/ttyUSB…`-/`ttyACM…`-Pfad ist ebenfalls möglich. USB-Seriennummer ist verbindlich, auch bei einem dynamischen Pfad. Serielle Parameter: 2400 Baud (änderbar), 8E1 (fest).
- Autostart optional (Vorgabe: aus, für sichere Migration). Start/Stop über Eingang.
- Probe: 12 s, Telegramm-Timeout: 15 s, Retry: 5 s. Freshness getrennt für Leistung (15 s) und Energie (30 s) konfigurierbar. Diese Vorgaben ersetzen nicht die eigenen Grenzwerte abhängiger Flows.
- Globale Ausgabe optional (Vorgabe: ein). Präfix frei konfigurierbar; einfache Buchstaben, Ziffern, Bindestriche und Unterstriche.
- Optional `msg.obis` mit erkannten OBIS-Codes, DLMS-Typ, Rohwert und ggf. Skalierung/Einheit. Rohwerte als Hexstring bei Binärfeldern, 64-Bit-BigInt als Dezimalstring. Nicht in globale Variablen schreiben.

## Schnittstelle

Ausgang 1: `msg.topic = "KAIFA-HAUS/werte"`, `msg.payload` mit flachen Schlüsseln aus dem jeweils empfangenen Telegramm. Globaler Kontext wie bisher mit verschachtelten Pfaden (z. B. `global.get("KAIFA-HAUS").Leistung.Ein`).

| Feld | Einheit/Inhalt |
| --- | --- |
| Spannung.L1/L2/L3 | V |
| Strom.L1/L2/L3 | A |
| Leistung.Ein / Leistung.Aus | W (Bezug / Einspeisung) |
| Leistung.Netto | W; Bezug minus Einspeisung, nur wenn beide im selben Telegramm vorliegen |
| Bezug.gesamt / Einspeisung.gesamt | kWh |
| BlindenergieInduktiv_varh / BlindenergieKapazitiv_varh | varh |
| Leistungsfaktor | falls vorhanden |
| Info.Datum / Info.Uhrzeit / Info.DatumUhrzeit | Zählerzeit |
| Info.Zaehlernummer | Zählernummer (Text) |
| Info.LeistungUpdateMs / Info.BezugUpdateMs | lokale Empfangszeit (Unix-ms) nur bei gültigem Feld |
| Info.Connected | seit erfolgreichem Telegramm verbunden; bei Stop/Timeout false |
| Info.MeterFresh | verbunden und beide Zeitstempel im jeweiligen Freshness-Fenster |
| Info.AgePowerS / Info.AgeEnergyS | Sekunden seit Messwert, null vor erstem Empfang |
| Info.TelegramCount | gültig dekodierte Telegramme seit Erzeugung der Node |
| Info.ErrorCount | Prüfsummen-/Decoderfehler und gemeldete Betriebsfehler; wiederholte Betriebsfehler können dedupliziert sein |

Fehlende Felder überschreiben keine Messwerte. Alte Werte und Empfangszeitstempel bleiben beim Stop erhalten. Diagnosefelder im globalen Kontext werden während aktiver Abfrage sekündlich aktualisiert; bei Stop werden die Verbindungs-/Freshness-Flags auf false gesetzt. `Leistung.Netto` statt des skalaren `Leistung` erhält die bereits vorhandene Objektstruktur `Leistung.Ein/Aus`.

Ausgang 2: `msg.topic = "KAIFA-HAUS/fehler"`, `msg.payload` mit `code`, `meldung` und ggf. Details/Hinweis/Retry. Ein separater Debug-Ausgang ist sinnvoll. Der Node-Status ist ab 0.2.0 konfigurierbar; die Messwertschnittstelle bleibt unverändert.

## Statusanzeige und Handbuch

Standard: Nettoleistung, Bezugszählerstand und Messwertalter. Beispiel: `Bezug 1400 W | ↓ 12345.678 kWh | Alter 0.0/0.0 s`. Im Editor können zusätzlich Spannung und Strom (je L1/L2/L3), Einspeisezählerstand und Telegramm-/Fehlerzähler gewählt werden. Alle sieben Felder sind unabhängig abwählbar. Alter = Bezugsleistung/Bezugsenergie in Sekunden; sekündliche Aktualisierung zwischen Telegrammen. ↓/↑ = Bezug/Einspeisung, T/F = Telegramme/Fehler. Fehlende Felder: —; abgelaufene Werte: (alt). Der Status nutzt nur vollständige Messwertgruppen der aktuellen Verbindung, behält deren eigene Empfangszeit und kennzeichnet sie anhand der Leistungs-/Energie-Altersgrenzen. Bei Verbindungsverlust wird der Anzeigepuffer gelöscht. Gelb bei fehlenden/alten Daten, rot bei gemeldeten Fehlern, grau bei Stopp. Fehlerzustände haben Vorrang vor der sekündlichen Anzeige. Bei allen Feldern aus: Empfängt. Lange Statuszeilen können im Editor abgeschnitten werden.

Das vollständige deutschsprachige Handbuch ist in der Node eingebettet: Node auswählen, Hilfe-Seitenleiste (Buch-/Fragezeichen-Symbol) öffnen. Dort stehen Inbetriebnahme, Einstellungen, Status, Ein-/Ausgänge, globale Variablen, Fehlerbehebung, technische Grenzen und Updatehinweise. Es funktioniert ohne Internetzugriff. Ältere Node-Instanzen erhalten die drei Standardfelder auch ohne erneuten Deploy ihrer Konfiguration. Die Statusoptionen beeinflussen weder Ausgänge noch globale Variablen.

## Decoder und Grenzen

Der M-Bus-Parser prüft Rahmenlänge und Prüfsumme und setzt Fragmente zusammen. DLMS encryption-only 0x20/0x21 wird wie im ursprünglichen Decoder per AES-128-CTR (GCM-Counter-Stream ohne Authentifizierungstag) entschlüsselt. Es findet **keine kryptografische Authentifizierung** statt; Prüfsumme und Strukturprüfung ersetzen keinen Tag. Andere DLMS-Sicherheitsprofile werden explizit abgelehnt. Die OBIS-Zuordnungen und Skalierung entsprechen der ursprünglichen Installation; unbekannte Register lassen sich optional in `msg.obis` ansehen. Kumulative Energie wird weiterhin als JavaScript-Zahl in kWh ausgegeben, daher sind sehr grosse 64-Bit-Werte nicht beliebig exakt; Rohdaten bleiben als Dezimalstring verfügbar. Negative oder nicht endliche Bezugs-/Einspeiseleistungs- und Energiewerte werden nicht veröffentlicht. `Info.MeterFresh` ist eine Zeitprüfung, keine Garantie für richtige Messwerte. Die vorhandene Peak-Shaving-Regelung muss weiter ihre eigenen Alters- und Plausibilitätsprüfungen verwenden.

## Tests

`npm test` nutzt ausschliesslich synthetische Daten und einen simulierten seriellen Prozess; keine echten Zählernummern oder Schlüssel. Enthalten sind Entschlüsselung, DLMS/OBIS-Skalierung, 64-Bit-Wert, Compact Array, optionale OBIS-Rohdaten, fehlerhafte Prüfsumme, fragmentiertes Telegramm, Ausgänge, globale Werte, Start/Stop/Close. Zusätzliche Tests prüfen Status-Standardwerte, alle Optionen, fehlende/alte Felder, Teiltelegramme, Fehlerpriorität, sekündliche Aktualisierung, Editor-Registrierung und integrierte Hilfe. Die Version 0.2.0 wurde noch nicht am physischen Zähler bzw. im echten Node-RED-Editor geprüft; vor produktiver Verwendung validieren.

## Datenschutz und Lizenz

Keine installationsspezifischen Schlüssel, Gerätepfade, Seriennummern, Adressen oder vollständigen Original-Flow-Exporte veröffentlichen. Rohdaten können Zähleridentifikatoren enthalten. Lizenz noch nicht durch den Eigentümer festgelegt (`UNLICENSED`); keine automatische npm-Veröffentlichung. Nur die bereinigten Quelldateien aus diesem Paket in das Repository übernehmen.
