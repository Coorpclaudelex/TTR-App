// TTR-App Installer – gehört in den Kurzbefehl (Aktion "Inline-Skript ausführen" von Scriptable)
const url = "https://github.com/Coorpclaudelex/TTR-App/releases/latest/download/TTR-App-iPhone.js";
const req = new Request(url);
const code = await req.loadString();
if (code.indexOf("TTR-App – für jeden Spieler") < 0) throw new Error("Download fehlgeschlagen – bitte Internet prüfen.");
let fm;
try { fm = FileManager.iCloud(); fm.documentsDirectory(); } catch (e) { fm = FileManager.local(); }
fm.writeString(fm.joinPath(fm.documentsDirectory(), "TTR-App.js"), code);
Keychain.set("ttr-update-check", String(Date.now()));
Script.complete();
