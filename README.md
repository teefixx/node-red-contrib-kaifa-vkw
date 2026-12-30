# node-red-contrib-kaifa-vkw

Der Node `KAIFA VKW` liest die DLMS-Telegramme eines KAIFA MA309 im Netz von Vorarlberg Netz über einen USB-M-Bus-Adapter. Er liefert unter anderem Bezug, Einspeisung, Spannung und Strom an Node-RED. Messwerte und Verbindungsstatus stehen optional im globalen Kontext zur Verfügung.

## Voraussetzungen

- Linux oder Venus OS mit Node.js ab 18 und Node-RED ab 3.0
- USB-M-Bus-Pegelwandler mit passender udev-Regel und Zugriff für den Node-RED-Dienst. Unter Venus OS den Adapter von Victrons `serial-starter` ausnehmen.
- `/bin/sh`, `readlink`, `stty` und `cat`. Der Node nutzt zusätzlich `fuser`, falls verfügbar. Externe npm-Abhängigkeiten sind nicht erforderlich.
- Individueller 128-Bit-Zählerschlüssel

## Installation

Flows und Credentials sichern. Im Benutzerverzeichnis von Node-RED als Dienstbenutzer ausführen (unter Venus OS häufig `/data/home/nodered/.node-red`):

```sh
npm install https://github.com/teefixx/node-red-contrib-kaifa-vkw/archive/refs/heads/main.tar.gz
```

Node-RED neu starten. Alternativ lässt sich eine mit `npm pack` erstellte Paketdatei über **Menü → Palette verwalten → Installieren → Paket hochladen** installieren, sofern diese Funktion freigeschaltet ist.

## Inbetriebnahme

1. Unter **input** den Node **KAIFA VKW** auf die Arbeitsfläche ziehen und den USB-Adapter auswählen.
2. Den Zählerschlüssel als 32 Hexzeichen im Passwortfeld eintragen. Node-RED speichert ihn als Credential. Autostart zunächst deaktiviert lassen.
3. Beide Ausgänge mit Debug-Nodes verbinden und den Flow deployen. **Nur ein Leser darf den USB-Port verwenden.**
4. Mit einem Inject-Node den Text `start` als `msg.payload` senden. Messwerte, Einheiten, Zeitstempel und Verhalten bei Verbindungsverlust prüfen. Mit `stop` endet die Abfrage.
5. Bei Bedarf Autostart aktivieren. Vor dem Einsatz in einer Leistungsregelung die Messwerte am physischen Zähler und in der eigenen Node-RED-Umgebung prüfen.

## Konfiguration

- **USB-Serial** ist die eindeutige Seriennummer des USB-Adapters. Wähle den Adapter in der Liste oder trage die Nummer manuell ein. Bei jedem Start und jeder Wiederverbindung sucht die Node unter `/dev/ttyUSB*` und `/dev/ttyACM*` nach der exakt passenden Seriennummer und prüft sie unmittelbar vor dem Öffnen erneut. Der zuletzt gewählte Pfad dient nur zur Orientierung.
- Nach einem Wechsel der USB-Buchse oder des Hubs ist kein Deploy nötig. Falls kein Anschluss oder mehrere Anschlüsse passen, bleibt der Leser getrennt und sucht nach der Retry-Zeit erneut. Prüfe bei Problemen die Seriennummer und die Leserechte für `/dev` und `/sys`. Bei einem Adaptertausch die neue USB-Serial auswählen und deployen.
- Serielle Schnittstelle mit 2400 Baud (änderbar) und 8E1 (fest).
- Verbindungsprüfung 12 s, Telegramm-Timeout 15 s, erneuter Versuch nach 5 s. Die Altersgrenzen für Leistung (15 s) und Energie (30 s) sind getrennt einstellbar.
- Mit **Globale Variable** kannst du ausgewählte Werte in allen Flows derselben Node-RED-Instanz abrufen, auch ohne Verbindung zu Ausgang 1. Diese Option ist standardmässig aktiviert. **Präfix Globale Variable** legt den gemeinsamen Namen im globalen Kontext und den Anfang beider Topics fest. Verwende pro Zähler ein eigenes Präfix. Das Standardpräfix `KAIFA-HAUS` lässt sich ändern und darf Buchstaben, Ziffern, Bindestriche und Unterstriche enthalten.
- Optional enthält `msg.obis` die erkannten OBIS-Codes, DLMS-Typen, Rohwerte und verfügbare Skalierungen und Einheiten. Binärfelder erscheinen als Hexstrings und 64-Bit-Ganzzahlen als Dezimalstrings.

## Werte auswählen

Für jeden Wert bestimmen **Global** und **Ausgang 1** unabhängig voneinander das Ziel. Die Checkboxen in der Kopfzeile wählen die ganze Spalte an oder ab. Standardmässig sind alle Werte für beide Ziele ausgewählt. Der Hauptschalter **Globale Variable** pausiert alle globalen Schreibvorgänge und erhält die Auswahl.

Ein leerer alternativer Name übernimmt den Standardnamen. Ein eingetragener Name gilt für beide Ziele. Beispiel für `Leistung.Ein` mit dem Namen `Netz.Bezug` sind `msg.payload["Netz.Bezug"]` und `global.get("KAIFA-HAUS.Netz.Bezug")`. Das globale Präfix wird automatisch vorangestellt. Erlaubt sind Buchstaben (A–Z, a–z, Umlaute und ß), Ziffern, Bindestrich und Unterstrich. Punkte trennen Pfadteile. Namen müssen je Ziel eindeutig sein. Global darf ein Wert keinen anderen Pfad enthalten, etwa `Netz` neben `Netz.Bezug`.

Abgewählte oder umbenannte globale Werte bleiben unter dem alten Namen stehen und werden dort nicht mehr aktualisiert. Prüfe deshalb die Zugriffe in nachfolgenden Flows, insbesondere für Peak Shaving und Aktualitätsprüfungen. Berechnungen, Statusanzeige, Fehlerausgang und die separate Option für `msg.obis` bleiben unabhängig von der Auswahl.

## Ausgänge

### 1. Messwerte

Bei Standardpräfix lautet das Topic `KAIFA-HAUS/werte`. Der Payload enthält die ausgewählten Felder des empfangenen Telegramms als flache Schlüssel, etwa `msg.payload["Leistung.Ein"]`. Im globalen Kontext sind die Werte verschachtelt, etwa `global.get("KAIFA-HAUS").Leistung.Ein`.

| Feld | Einheit/Inhalt |
| --- | --- |
| Spannung.L1/L2/L3 | V |
| Strom.L1/L2/L3 | A |
| Leistung.Ein / Leistung.Aus | W (Bezug / Einspeisung) |
| Leistung.Netto | W. Bezug minus Einspeisung, nur wenn beide im selben Telegramm vorliegen |
| Bezug.gesamt / Einspeisung.gesamt | kWh |
| BlindenergieInduktiv_varh / BlindenergieKapazitiv_varh | varh |
| Leistungsfaktor | falls vorhanden |
| Info.Datum / Info.Uhrzeit / Info.DatumUhrzeit | Zählerzeit |
| Info.Zaehlernummer | Zählernummer (Text) |
| Info.LeistungUpdateMs / Info.BezugUpdateMs | lokale Empfangszeit (Unix-ms) nur bei gültigem Feld |
| Info.Connected | seit erfolgreichem Telegramm verbunden. bei Stop/Timeout false |
| Info.MeterFresh | verbunden und beide Zeitstempel im jeweiligen Freshness-Fenster |
| Info.AgePowerS / Info.AgeEnergyS | Sekunden seit Messwert, null vor erstem Empfang |
| Info.TelegramCount | gültig dekodierte Telegramme seit Erzeugung der Node |
| Info.ErrorCount | Prüfsummen-/Decoderfehler und gemeldete Betriebsfehler. wiederholte Betriebsfehler können dedupliziert sein |

Fehlende Felder überschreiben keine Messwerte. Beim Stoppen bleiben Messwerte und Empfangszeiten erhalten. Bei aktivierter globaler Ausgabe und entsprechender Auswahl setzt der Node `Info.Connected` und `Info.MeterFresh` auf `false`. Während der Abfrage aktualisiert er die ausgewählten Diagnosefelder im globalen Kontext jede Sekunde.

### 2. Fehler

Bei Standardpräfix lautet das Topic `KAIFA-HAUS/fehler`. Der Payload enthält `code`, `meldung` und je nach Fehler weitere Details, Hinweise oder Angaben zum nächsten Versuch.

## Statusanzeige und Hilfe

Die Statuszeile zeigt standardmässig Nettoleistung, Bezugszählerstand und Messwertalter, zum Beispiel `Bezug 1400 W | ↓ 12345.678 kWh | Alter 0.0/0.0 s`. Die beiden Alterswerte beziehen sich auf Bezugsleistung und Bezugsenergie in Sekunden. Zusätzlich lassen sich Spannung und Strom je Phase, Einspeisezählerstand und Telegramm-/Fehlerzähler einblenden. Alle sieben Felder sind unabhängig wählbar.

Der Status zeigt nur vollständige Messwertgruppen der aktuellen Verbindung. Fehlende Werte erscheinen als `—`, abgelaufene als `(alt)`. Gelb kennzeichnet fehlende oder veraltete Daten, Rot einen Fehler und Grau einen gestoppten Leser. Bei Verbindungsverlust leert der Node den Anzeigepuffer. Die Anzeigeoptionen haben keinen Einfluss auf die Ausgänge oder den globalen Kontext.

Das deutschsprachige Handbuch ist offline verfügbar. Dazu den Node auswählen und die Hilfe-Seitenleiste im Editor öffnen.

## Decoder und Grenzen

Der M-Bus-Parser prüft Rahmenlänge und Prüfsumme und setzt Fragmente zusammen. Der Decoder unterstützt DLMS Encryption-only 0x20/0x21 mit AES-128-CTR (GCM-Counter-Stream ohne Authentifizierungstag). **Die Telegramme sind kryptografisch nicht authentifiziert.** Andere DLMS-Sicherheitsprofile lehnt der Decoder ab.

Kumulative Energie wird als JavaScript-Zahl in kWh ausgegeben. Bei sehr grossen 64-Bit-Werten kann die Genauigkeit abnehmen. Der Rohwert bleibt als Dezimalstring verfügbar. Negative oder nicht endliche Werte für Bezugs- und Einspeiseleistung sowie Energie werden verworfen.

`Info.MeterFresh` kennzeichnet die Aktualität der Messwerte. Abhängige Regelungen wie Peak Shaving sollten Alter und Plausibilität der Werte zusätzlich selbst prüfen.

## Tests und Datenschutz

`npm test` prüft mit synthetischen Telegrammen und einem simulierten seriellen Prozess unter anderem Entschlüsselung, OBIS-Skalierung, Prüfsummen, Ausgänge, globalen Kontext, Statusanzeige und Editor-Registrierung.

Rohdaten können Zählerkennungen enthalten. Vor dem Teilen von Debug-Ausgaben oder Flow-Exporten Schlüssel, Seriennummern und andere installationsspezifische Angaben entfernen.

## Lizenz

[MIT-Lizenz](LICENSE) · Copyright © 2026 teefixx
