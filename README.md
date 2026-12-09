# TTR·APP 🏓

Deine TTR-Zentrale für den Tischtennis-Mannschaftssport: Gegner, Siegchancen, TTR-Plus/Minus, Prognosen, Vor- und Spielberichte. Die App lädt alle Daten automatisch aus **deinem eigenen myTischtennis-Konto**.

> Inoffizielles Hobby-Projekt. Es ist nicht mit der myTischtennis GmbH, dem DTTB oder den Landesverbänden verbunden.

## Was die App kann

- **Login-Fenster:** Du meldest dich auf der echten myTischtennis-Seite an. Dein Passwort sieht die App nie.
- **Alle Wettbewerbe:** Liga, Pokal und weitere Mannschaften in einer gemeinsamen Agenda.
- **Spieltag:** wahrscheinliche Gegner nach Braunschweiger System, Siegchance und mögliches TTR-Plus/Minus für jedes Spiel, Direktvergleich aus 6 Saisons und eigene Notizen zu Gegnern.
- **Team:** Aufstellung und Doppel, abgeleitet aus den tatsächlichen Einsätzen; Mannschafts-Prognose.
- **Saison:** jedes Spiel mit TTR-Veränderung; Pokalspiele sind markiert.
- **Ziel:** TTR-Ziel und Countdown bis zum nächsten Q-TTR-Stichtag.
- **Liga:** Tabelle und Tabellen-Prognose zum Saisonende (Simulation mit Unsicherheit).
- **Berichte:** Vorbericht und Spielbericht mit Fakten und Man of the Match, per WhatsApp teilbar.

Es gilt: Wer selbst kein Premium hat, sieht nur, was myTischtennis ihm auch auf der Website zeigt. Die App umgeht keine Bezahlschranke.

## Installation

### Android
1. Lade die APK auf dem Handy herunter: **[TTR-App.apk](https://github.com/Coorpclaudelex/TTR-App/releases/latest/download/TTR-App.apk)**
2. Öffne die Datei. Android fragt einmalig, ob der Browser „unbekannte Apps installieren“ darf. Erlaube das.
3. Starte die App und tippe auf **„Mit myTischtennis verbinden“**.

Updates installierst du auf die gleiche Weise: die neue APK herunterladen und über die alte App installieren.

### iPhone (Scriptable + Kurzbefehl)
1. Installiere die kostenlose App [Scriptable](https://apps.apple.com/app/scriptable/id1405459188) und öffne sie einmal.
2. Tippe auf den **Kurzbefehl-Link** aus dem Verein und dann auf „Kurzbefehl hinzufügen“.
3. Starte den Kurzbefehl „TTR-App installieren“. Er lädt die App in Scriptable und öffnet sie.
4. Melde dich bei myTischtennis an. Fertig.

Updates kommen danach automatisch: Die App prüft beim Start (höchstens alle 6 Stunden), ob es eine neue Version gibt, und tauscht sich selbst aus.
Für den Homebildschirm: lange auf den Bildschirm drücken → „+“ → Scriptable-Widget → Skript „TTR-App“ wählen.

**Kurzbefehl einmalig anlegen (nur für die Person, die den Link verteilt):**
1. In der Kurzbefehle-App einen neuen Kurzbefehl namens „TTR-App installieren“ anlegen.
2. Aktion **„Inline-Skript ausführen“** (Scriptable) hinzufügen, den Inhalt von [`ios/Kurzbefehl-Installer.js`](ios/Kurzbefehl-Installer.js) einfügen und „In App ausführen“ einschalten.
3. Aktion **„URL öffnen“** mit `scriptable:///run/TTR-App` dahinter setzen.
4. Kurzbefehl teilen → „iCloud-Link kopieren“. Diesen Link verschickst du.

### Browser (Lesezeichen)
Der Inhalt von `TTR-Lesezeichen.txt` aus dem Release lässt sich als Lesezeichen-URL speichern. Tippe auf das Lesezeichen, während du auf mytischtennis.de eingeloggt bist.

## Datenschutz

- Die Anmeldung läuft ausschließlich auf der Original-Seite von myTischtennis, inklusive Captcha. Es gibt keinen eigenen Server.
- Alle Daten bleiben auf deinem Gerät (lokaler Speicher, getrennt je Nutzer).
- Gespeichert werden nur Spielernamen, Ergebnisse und TTR-Werte. Profildaten wie Adresse, Bankdaten oder Geburtstag werden nicht gespeichert.
- „Abmelden“ löscht Cookies und alle gespeicherten App-Daten.

## Hinweise und Risiken

- Die App liest die Seiten von myTischtennis so, wie dein Browser es tut. Ob das mit den Nutzungsbedingungen von myTischtennis vereinbar ist, prüfst du selbst. Nutze die App nur für deinen eigenen Account und in normalem Umfang.
- Wenn myTischtennis seine Seite umbaut, kann die App vorübergehend nicht funktionieren.
- Der Signatur-Schlüssel (`android/app/ttr-release.jks`) liegt bewusst im öffentlichen Repository, damit GitHub automatisch bauen kann. Das heißt: Jeder könnte eine APK mit derselben Signatur bauen. Lade die APK deshalb **nur aus den Releases dieses Repositorys** herunter. Für einen größeren Nutzerkreis sollte der Schlüssel in GitHub Secrets verschoben werden.

## Aufbau (für Entwickler)

```
src/TTR-App.js        Hauptlogik und Oberfläche (zugleich das iPhone-Skript)
src/web-glue.js       Login-Fenster, Ladebildschirm, Abmelden (App und Lesezeichen)
ios/                  Installer-Code für den iPhone-Kurzbefehl
tools/build.mjs       erzeugt android/app/src/main/assets/ttr.js und dist/*
android/              Android-Hülle (WebView + Injektion von ttr.js)
.github/workflows/    baut bei jedem Push auf main die APK und veröffentlicht ein Release
test/app_test.py      End-to-End-Test gegen eine nachgebaute myTischtennis-Seite
```

Lokal bauen:

```bash
npm install && npm run build
cd android && gradle assembleRelease
```

Eine iOS-App (TestFlight) kann später auf derselben Basis ergänzt werden. Dafür ist ein Apple-Developer-Account nötig (99 €/Jahr).
