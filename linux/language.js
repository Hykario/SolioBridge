"use strict";
// One catalog for the script-free HTTPS enrollment pages and the dashboard.
(() => {
  const de = {
    "CPU power": "CPU-Leistung", "Current frequency": "Aktuelle Frequenz",
    "Average frequency": "Mittlere Frequenz", "Now": "Jetzt",
    "Time-weighted average over the last sample interval": "Zeitgewichteter Mittelwert im letzten Messintervall",
    "Clock setting reported by the kernel at the last sample": "Vom Kernel gemeldete Taktstufe bei der letzten Messung",
    "Average frequency and CPU load over the last minute": "Mittlere Frequenz und CPU-Last der letzten Minute",
    "Power mode": "Leistungsmodus", "Frequency": "Frequenz", "Performance": "Höchstleistung",
    "Balanced": "Ausgewogen", "Power saving": "Energiesparen", "Manual": "Manuell",
    "Fixed": "Fest", "Automatic scaling": "Automatische Anpassung",
    "CPU runs at 1500 MHz until the gateway is running.": "Die CPU läuft mit 1500 MHz, bis das Gateway bereit ist.",
    "CPU settings saved.": "CPU-Einstellungen gespeichert.",
    "CPU control unavailable.": "CPU-Steuerung nicht verfügbar.",
    "Could not apply CPU settings.": "CPU-Einstellungen konnten nicht übernommen werden.",
    "Choose a supported CPU mode and frequency.": "Wähle einen unterstützten CPU-Modus und eine gültige Frequenz.",
    "API tokens": "API-Token", "API token": "API-Token", "Create token": "Token erstellen",
    "Give local apps access to bridge status and controls.": "Gib lokalen Apps Zugriff auf Status und Steuerung der Bridge.",
    "Copy API address": "API-Adresse kopieren", "API address copied.": "API-Adresse kopiert.",
    "Address selected. Use your device’s copy action.": "Adresse markiert. Kopiere sie auf deinem Gerät.",
    "Token name": "Token-Name", "Home automation": "Hausautomation",
    "Allow bridge control": "Bridge-Steuerung erlauben",
    "Allows panel changes, bridge and Zigbee2MQTT restarts, and signed firmware updates.": "Erlaubt die Bedienung der Bridge, Neustarts von Bridge und Zigbee2MQTT sowie signierte Firmware-Updates.",
    "Checks for signed firmware every six hours. Allow restarts and updates to install from Home Assistant.": "Prüft alle sechs Stunden auf signierte Firmware. Erlaube Neustarts und Updates zur Installation über Home Assistant.",
    "Allow restarts and updates": "Neustarts und Updates erlauben",
    "Anyone who can publish these commands can restart the bridge or Zigbee2MQTT and install signed bridge firmware.": "Wer diese Befehle senden darf, kann die Bridge oder Zigbee2MQTT neu starten und signierte Bridge-Firmware installieren.",
    "SolioBridge on MQTT": "SolioBridge über MQTT",
    "Publish bridge status to the saved broker.": "Veröffentliche den Bridge-Status auf dem gespeicherten Broker.",
    "The local broker is only accessible on the bridge.": "Der lokale Broker ist nur auf der Bridge erreichbar.",
    "Allow panel control": "Bedienung über MQTT erlauben",
    "Anyone who can publish commands can change the status light, volume and spoken IP setting.": "Wer Befehle senden darf, kann Statuslicht, Lautstärke und IP-Ansage ändern.",
    "Bridge MQTT settings saved.": "MQTT-Einstellungen der Bridge gespeichert.",
    "Turn off bridge MQTT before changing brokers.": "Deaktiviere SolioBridge über MQTT vor dem Brokerwechsel.",
    "Use a different base topic.": "Wähle ein anderes Basisthema.",
    "Invalid bridge MQTT settings.": "Ungültige MQTT-Einstellungen für die Bridge.",
    "Broker offline. Remove retained messages manually.": "Broker offline. Entferne gespeicherte MQTT-Nachrichten manuell.",
    "Friendly name": "Anzeigename", "Rename": "Umbenennen", "Rename bridge": "Bridge umbenennen",
    "This also changes the MQTT topic. Update any direct subscriptions.": "Auch das MQTT-Thema ändert sich. Passe direkte Abonnements an.",
    "Update Home Assistant entity IDs": "Entitäts-IDs in Home Assistant aktualisieren",
    "Home Assistant will recreate the entities. Update automations that use the old IDs.": "Home Assistant legt die Entitäten neu an. Passe Automatisierungen mit alten IDs an.",
    "Choose a different friendly name.": "Wähle einen anderen Anzeigenamen.",
    "Enter a friendly name.": "Gib einen Anzeigenamen ein.",
    "Enable Home Assistant discovery first.": "Aktiviere zuerst die Home Assistant-Erkennung.",
    "Reconnect to the broker before renaming.": "Stelle vor dem Umbenennen die Brokerverbindung wieder her.",
    "Check broker access": "Brokerzugriff prüfen",
    "Token created": "Token erstellt", "Token selected. Use your device’s copy action.": "Token markiert. Kopiere ihn auf deinem Gerät.",
    "Save this token now. You can only see it once.": "Speichere diesen Token jetzt. Er wird nur einmal angezeigt.",
    "Read only": "Nur lesen", "Bridge control": "Bridge-Steuerung", "Copied": "Kopiert",
    "Revoke": "Widerrufen", "Revoke token?": "Token widerrufen?", "Token revoked.": "Token widerrufen.",
    "Access will stop immediately.": "Der Zugriff endet sofort.", "Token not found.": "Token nicht gefunden.",
    "Enter a token name.": "Gib einen Token-Namen ein.",
    "Revoke a token before adding another.": "Widerrufe zuerst einen Token.",
    "Choose a different token name.": "Wähle einen anderen Token-Namen.",
    "For the dashboard and Zigbee2MQTT.": "Für das Dashboard und Zigbee2MQTT.",
    "Change": "Ändern", "Done": "Fertig", "SSH access": "SSH-Zugang",
    "Saved": "Gespeichert", "Waiting": "Warten", "Setup": "Einrichtung", "Enabled": "Aktiv",
    "Check the network and port 22.": "Prüfe das Netzwerk und Port 22.",
    "Connect from a terminal": "Im Terminal verbinden", "Copy": "Kopieren",
    "Copy solio command": "Befehl für solio kopieren", "Copy root command": "Befehl für root kopieren",
    "Allow root login": "Root-Anmeldung erlauben",
    "Anyone with SSH access gets full control of the bridge.": "Alle mit SSH-Zugang erhalten volle Kontrolle über die Bridge.",
    "Root login enabled.": "Root-Anmeldung aktiviert.", "Root login disabled.": "Root-Anmeldung deaktiviert.",
    "Command copied.": "Befehl kopiert.", "Command selected. Use your device’s copy action.": "Befehl markiert. Kopiere ihn auf deinem Gerät.",
    "Verify the bridge fingerprint": "Fingerabdruck der Bridge prüfen",
    "Compare this fingerprint on your first connection.": "Vergleiche den Fingerabdruck bei der ersten Verbindung.",
    "Sign-in methods": "Anmeldemethoden", "Enable SSH": "SSH aktivieren",
    "Add a key or set a password.": "Füge einen Schlüssel hinzu oder lege ein Passwort fest.",
    "Public keys": "Öffentliche Schlüssel", "Add key": "Hinzufügen", "Remove": "Entfernen",
    "Add a public key": "Öffentlichen Schlüssel hinzufügen", "Key name": "Schlüsselname", "Work laptop": "Arbeitslaptop",
    "Public key (Ed25519 or ECDSA P-384)": "Öffentlicher Schlüssel (Ed25519 oder ECDSA P-384)",
    "Use a .pub file. Never paste a private key.": "Nutze eine .pub-Datei. Füge nie einen privaten Schlüssel ein.",
    "SSH password": "SSH-Passwort", "Save password": "Passwort speichern",
    "Separate from your dashboard password.": "Unabhängig vom Dashboard-Passwort.",
    "Set password": "Passwort festlegen", "Set SSH password": "SSH-Passwort festlegen", "Change SSH password": "SSH-Passwort ändern",
    "Turn off SSH?": "SSH deaktivieren?", "Turn off SSH": "SSH deaktivieren",
    "Active SSH sessions will end.": "Aktive SSH-Sitzungen werden beendet.",
    "Remove public key?": "Öffentlichen Schlüssel entfernen?", "Remove SSH password?": "SSH-Passwort entfernen?",
    "This turns off SSH and ends active sessions.": "SSH wird deaktiviert. Aktive Sitzungen werden beendet.",
    "SSH settings changed. Try again.": "Die SSH-Einstellungen haben sich geändert. Versuche es erneut.",
    "Set a password or add a public key first.": "Lege zuerst ein Passwort fest oder füge einen öffentlichen Schlüssel hinzu.",
    "SSH enabled.": "SSH aktiviert.", "SSH disabled.": "SSH deaktiviert.",
    "SSH sign-in password saved.": "SSH-Passwort gespeichert.", "SSH sign-in password removed.": "SSH-Passwort entfernt.",
    "Enter a name and one Ed25519 or ECDSA P-384 public key.": "Gib einen Namen und einen öffentlichen Schlüssel ein (Ed25519 oder ECDSA P-384).",
    "Remove a key before adding another.": "Entferne zuerst einen Schlüssel.",
    "This public key is already listed.": "Dieser öffentliche Schlüssel ist bereits eingetragen.",
    "SSH public key added.": "SSH-Schlüssel hinzugefügt.", "SSH public key removed.": "SSH-Schlüssel entfernt.",
    "SSH key not found.": "SSH-Schlüssel nicht gefunden.", "Invalid SSH action.": "Ungültige SSH-Aktion.",
    "Last sign-in method removed. SSH disabled.": "Letzte Anmeldemethode entfernt. SSH deaktiviert.",
    "SSH unavailable.": "SSH nicht verfügbar.", "Cannot apply SSH settings.": "SSH-Einstellungen konnten nicht übernommen werden.",
    "Sign in · SolioBridge": "Anmelden · SolioBridge",
    "Sign in to SolioBridge": "Bei SolioBridge anmelden",
    "Sign in to Zigbee2MQTT": "Bei Zigbee2MQTT anmelden",
    "Bridge password": "Bridge-Passwort", "Sign in": "Anmelden", "Sign out": "Abmelden",
    "Incorrect password. Try again.": "Falsches Passwort. Versuche es erneut.",
    "Set up SolioBridge": "SolioBridge einrichten",
    "Step 1 of 3": "Schritt 1 von 3", "Step 2 of 3": "Schritt 2 von 3", "Step 3 of 3": "Schritt 3 von 3",
    "Welcome to SolioBridge": "Willkommen bei SolioBridge",
    "Keep the bridge within reach.": "Halte die Bridge griffbereit.",
    "Start setup": "Einrichtung starten", "Confirm on your bridge": "An der Bridge bestätigen",
    "Tap the bridge button": "Bridge-Taste drücken",
    "Tap once while the light flashes blue (60 seconds).": "Drücke einmal kurz, solange das Licht blau blinkt (60 Sekunden).",
    "Setup expired": "Zeit abgelaufen", "Password not saved.": "Passwort nicht gespeichert.",
    "Create your password": "Passwort festlegen",
    "Finish within 5 minutes": "In 5 Minuten abschließen",
    "New password (15–128 characters)": "Neues Passwort (15–128 Zeichen)", "Repeat password": "Passwort wiederholen",
    "The passwords don’t match. Try again.": "Die Passwörter stimmen nicht überein. Versuche es erneut.",
    "Enter 15–128 characters without control characters.": "Gib 15–128 Zeichen ohne Steuerzeichen ein.",
    "Save and sign in": "Speichern und anmelden", "Setup in progress": "Einrichtung läuft",
    "Continue in the other browser. Don’t press the button.": "Fahre im anderen Browser fort. Drücke die Taste nicht.",
    "Please wait": "Bitte warten", "One moment": "Einen Moment",
    "Service unavailable. Retrying in five seconds.": "Dienst nicht verfügbar. Neuer Versuch in fünf Sekunden.",
    "Language": "Sprache", "Device": "Gerät", "Overview": "Übersicht", "Network": "Netzwerk",
    "Save": "Speichern", "Advanced": "Erweitert", "Local broker": "Lokaler Broker",
    "Settings": "Einstellungen", "General": "Allgemein", "Integrations": "Integrationen",
    "Lights & sound": "Licht & Ton", "Backup & restore": "Sichern & Wiederherstellen",
    "Activity log": "Aktivitätsprotokoll", "Updates": "Updates", "Maintenance": "Wartung",
    "Bridge navigation": "Bridge-Navigation", "Search settings": "Einstellungen suchen",
    "Open menu": "Menü öffnen", "Close menu": "Menü schließen",
    "No matching settings": "Keine passenden Einstellungen",
    "IP address": "IP-Adresse", "Date & time": "Datum & Uhrzeit", "Local name": "Lokaler Name",
    "Status light & button": "Statuslicht & Taste", "Gateway info": "Gateway-Info",
    "Muted": "Stumm", "Encrypted backup": "Verschlüsselte Sicherung",
    "Hardware unavailable": "Hardware nicht verfügbar", "Restart bridge": "Bridge neu starten",
    "Restarting bridge…": "Bridge wird neu gestartet…",
    "Reconnect to restart the bridge.": "Verbinde dich erneut, um die Bridge neu zu starten.",
    "Restart requires a secure dashboard connection.": "Zum Neustart ist eine sichere Verbindung zum Dashboard erforderlich.",
    "Restart is unavailable during a RAM trial.": "Im RAM-Testbetrieb ist kein Neustart möglich.",
    "RAM trial": "RAM-Testbetrieb",
    "Changes expire on restart. Skip Zigbee2MQTT setup.": "Änderungen gehen beim Neustart verloren. Überspringe die Zigbee2MQTT-Einrichtung.",
    "Wait for the current action to finish.": "Warte, bis der aktuelle Vorgang abgeschlossen ist.",
    "Restart bridge?": "Bridge neu starten?", "Both web apps will disconnect.": "Beide Web-Apps werden getrennt.",
    "Rebooting": "Neustart läuft", "Persistent Ethernet profile required.": "Ein dauerhaft gespeichertes Ethernet-Profil ist erforderlich.",
    "Dark mode": "Dunkler Modus", "Online": "Online", "Offline": "Offline",
    "Open Zigbee2MQTT": "Zigbee2MQTT öffnen", "Resources": "Ressourcen", "CPU load": "CPU-Last",
    "Memory": "Arbeitsspeicher", "Data disk": "Datenträger", "Chip temperature": "Chiptemperatur",
    "Connecting": "Verbinde…", "Waiting for data": "Warte auf Daten", "Recent activity": "Letzte Ereignisse",
    "View all logs": "Alle Protokolle", "Filter logs": "Protokolle filtern", "Filter by time, source or message…": "Zeit, Quelle oder Nachricht…",
    "Service events": "Dienstereignisse", "Source": "Quelle", "Message": "Nachricht",
    "Restart": "Neu starten", "Network details": "Netzwerkdetails",
    "Address assignment": "Adressvergabe", "Automatic (DHCP)": "Automatisch (DHCP)",
    "Static address": "Statische Adresse", "IPv4 address": "IPv4-Adresse", "Prefix length or mask": "Präfixlänge oder Maske",
    "Gateway (optional)": "Gateway (optional)", "DNS servers (optional)": "DNS-Server (optional)",
    "Confirm at the new address within 90 seconds or changes revert.": "Bestätige die neue Adresse innerhalb von 90 Sekunden. Sonst gelten wieder die alten Einstellungen.",
    "Apply": "Übernehmen", "Cancel": "Abbrechen",
    "Keep these settings": "Einstellungen behalten", "Service": "Dienst",
    "Zigbee2MQTT setup": "Zigbee2MQTT einrichten", "Standalone Zigbee2MQTT": "Eigenständiges Zigbee2MQTT",
    "Check the Activity log or restore a matching backup.": "Prüfe das Aktivitätsprotokoll oder stelle eine passende Sicherung wieder her.",
    "Network coordinator · TCP": "Netzwerkkoordinator · TCP", "Serial port": "Serieller Anschluss",
    "MQTT broker": "MQTT-Broker",
    "Server URL": "Server-URL", "Username": "Benutzername", "Password": "Passwort",
    "Clear saved password": "Gespeichertes Passwort löschen", "Base topic": "Basisthema",
    "Home Assistant discovery": "Home Assistant-Erkennung",
    "DNS server": "DNS-Server", "Wi-Fi": "WLAN", "Off": "Aus", "On": "Ein", "Enable Wi-Fi": "WLAN aktivieren",
    "Open setup network ·": "Offenes Einrichtungsnetz ·",
    "Setup closes when Wi-Fi connects. Reopen SolioBridge at its new address.": "Mit der WLAN-Verbindung endet die Einrichtung. Öffne SolioBridge unter der neuen Adresse.",
    "Wi-Fi network": "WLAN-Netzwerk", "Choose a network": "Netzwerk auswählen", "Other network…": "Anderes Netzwerk…",
    "Scan Wi-Fi networks": "WLAN-Netzwerke suchen", "Scan": "Suchen", "Network name (SSID)": "Netzwerkname (SSID)",
    "Security": "Sicherheit", "Open": "Offen", "Wi-Fi password": "WLAN-Passwort", "Connect": "Verbinden",
    "Forget network": "Netzwerk entfernen", "Enable Bluetooth": "Bluetooth aktivieren", "Scan Bluetooth devices": "Bluetooth-Geräte suchen",
    "Nearby Bluetooth Low Energy devices": "Bluetooth-Geräte in der Nähe", "Test connection": "Verbindung testen",
    "Local Matter bridge": "Lokale Matter-Bridge",
    "Controller must support Matter developer devices.": "Der Controller muss Matter-Entwicklergeräte unterstützen.",
    "Find a device or reading": "Gerät oder Messwert suchen", "Sharing status": "Freigabestatus",
    "All": "Alle", "Shared": "Geteilt", "Share": "Teilen", "Device or reading": "Gerät oder Messwert",
    "No matching devices": "Keine passenden Geräte", "Previous page": "Vorherige Seite", "Next page": "Nächste Seite",
    "Matter pairing QR code": "QR-Code zur Matter-Kopplung", "Manual pairing code": "Manueller Kopplungscode",
    "Pair controller": "Controller koppeln", "Cancel pairing": "Kopplung abbrechen", "Retry Matter": "Matter erneut starten",
    "Save & restart": "Speichern und neu starten", "Device button": "Gerätetaste",
    "Hold for 2 seconds to toggle the light. Release before 5 seconds.": "Für das Statuslicht 2 Sekunden halten. Vor 5 Sekunden loslassen.",
    "Status light": "Statuslicht", "Button presses": "Tastendrücke",
    "Show status light": "Statuslicht anzeigen", "Read IP address on tap": "IP-Adresse bei kurzem Tastendruck vorlesen",
    "Read IP address": "IP-Adresse vorlesen", "On short press": "Bei kurzem Tastendruck",
    "Speaker volume": "Lautstärke",
    "Test LED colors": "LED-Farben testen", "Play test tone": "Testton abspielen",
    "Factory reset": "Werkseinstellungen",
    "Erases all SolioBridge settings, sign-ins, Zigbee2MQTT and MQTT data.": "Löscht alle SolioBridge-Einstellungen, Zugänge, Zigbee2MQTT- und MQTT-Daten.",
    "Hold for 10 seconds. Release when the light flashes red.": "10 Sekunden halten. Bei rotem Blinken loslassen.",
    "Tap within 15 seconds to reset. Wait to cancel.": "Zum Zurücksetzen innerhalb von 15 Sekunden kurz drücken. Zum Abbrechen warten.",
    "After reset, open the dashboard and select Start setup.": "Danach im Dashboard „Einrichtung starten“ wählen.",
    "Administrator password": "Administratorpasswort", "Current password": "Aktuelles Passwort", "Change password": "Passwort ändern",
    "Signs everyone out of the dashboard and Zigbee2MQTT.": "Meldet alle vom Dashboard und von Zigbee2MQTT ab.",
    "Download backup": "Sicherung herunterladen", "Restore file": "Datei wiederherstellen",
    "Restore on this bridge only. Zigbee2MQTT pauses briefly.": "Wiederherstellung nur auf dieser Bridge. Zigbee2MQTT pausiert kurz.",
    "Backup contents": "Inhalt der Sicherung", "Included": "Enthalten", "Excluded": "Nicht enthalten",
    "Gateway settings, Zigbee network, devices and keys": "Gateway-Einstellungen, Zigbee-Netz, Geräte und Schlüssel",
    "Network, Bluetooth, Matter, access, panel, schedules and retained MQTT messages": "Netzwerk, Bluetooth, Matter, Zugänge, Licht und Ton, Zeitpläne und gespeicherte MQTT-Nachrichten",
    "Backup and restore require persistent storage.": "Für Sicherung und Wiederherstellung ist dauerhafter Speicher erforderlich.",
    "Diagnostics": "Diagnose", "Download diagnostics": "Diagnose herunterladen",
    "Zigbee2MQTT updates": "Zigbee2MQTT-Updates", "Installed": "Installiert",
    "Bridge firmware": "Bridge-Firmware", "Skip to content": "Zum Inhalt", "Time": "Zeit", "Uptime": "Betriebszeit",
    "Radio": "Funkmodul", "Auto restarts": "Automatische Neustarts",
    "Stopped": "Angehalten", "Stopping": "Wird beendet", "Starting": "Wird gestartet",
    "Opening radio": "Funkmodul wird geöffnet", "Setup ready": "Bereit zur Einrichtung", "Running": "Läuft",
    "Configuration error": "Konfigurationsfehler", "Restart limit": "Neustartlimit erreicht",
    "Retrying": "Neuer Versuch", "Failed": "Fehlgeschlagen", "External": "Extern", "Ready": "Bereit",
    "Persistent data": "Dauerhafte Daten", "App data in RAM": "App-Daten im RAM", "App data": "App-Daten",
    "Virtual Ethernet": "Virtuelles Ethernet", "IPv4 assignment": "IPv4-Zuweisung", "Guest address": "Gastadresse",
    "Automatic · DHCP": "Automatisch · DHCP",
    "10.0.2.15 or 10.0.2.20–254": "10.0.2.15 oder 10.0.2.20–254",
    "Use 10.0.2.15 or .20–254 and an IPv4 DNS server.": "Verwende 10.0.2.15 oder .20–254 und einen IPv4-DNS-Server.",
    "Restart the VM to apply network changes.": "Starte die VM für Netzwerkänderungen neu.",
    "Includes your MQTT password in plain text. Keep the file private.": "Enthält dein MQTT-Passwort im Klartext. Bewahre die Datei vertraulich auf.",
    "Image management": "Image-Verwaltung", "Image ID": "Image-ID", "Active slot": "Aktiver Slot",
    "Power off first. Run these commands from the repository root on the host.": "Schalte zuerst die VM aus. Führe diese Befehle auf dem Host im Stammverzeichnis des Repositorys aus.",
    "Build and boot the alternate slot": "Image für den anderen Slot erstellen und starten",
    "Boot the previous slot": "Vorherigen Slot starten", "Start the active image": "Aktives Image starten",
    "Power off VM": "VM ausschalten", "Power off VM?": "VM ausschalten?", "Start it from the host to reconnect.": "Zum Verbinden auf dem Host starten.",
    "Powering off": "Wird ausgeschaltet", "Not attached": "Nicht angeschlossen",
    "Test fixture": "Testumgebung", "QEMU lab": "QEMU-Testsystem",
    "Test loopback": "Testschleife", "Listening": "Warte auf Verbindung", "Client attached": "Client verbunden",
    "Radio unavailable": "Funkmodul nicht verfügbar", "STATIC": "STATISCH",
    "Settings saved. Restart the VM for network changes.": "Einstellungen gespeichert. Starte die VM neu, damit die Netzwerkänderungen wirksam werden.",
    "Saved · leave blank to keep": "Gespeichert · leer lassen zum Beibehalten", "Optional": "Optional",
    "Scanning…": "Suche…",
    "Bluetooth busy or unavailable.": "Bluetooth ist belegt oder nicht verfügbar.",
    "Unable to change Bluetooth power.": "Bluetooth lässt sich nicht umschalten.",
    "Bluetooth scan failed.": "Bluetooth-Suche fehlgeschlagen.", "Check Bluetooth settings.": "Prüfe die Bluetooth-Einstellungen.",
    "Changing Bluetooth power.": "Bluetooth wird umgeschaltet.", "Unnamed device": "Unbenanntes Gerät",
    "No matching events": "Keine passenden Ereignisse", "Waiting for events…": "Warte auf Ereignisse…",
    "Amber warning · Release now to cancel the reset.": "Gelbes Warnlicht · Lass jetzt los, um das Zurücksetzen abzubrechen.",
    "Flashing red · Release the button. A second tap confirms the reset.": "Rot blinkend · Lass die Taste los. Ein weiterer kurzer Druck bestätigt das Zurücksetzen.",
    "Tap once within 15 seconds of releasing to erase SolioBridge data. Wait to cancel.": "Drücke die Taste innerhalb von 15 Sekunden nach dem Loslassen einmal kurz, um die SolioBridge-Daten zu löschen. Warte zum Abbrechen.",
    "Resetting SolioBridge. Leave the power connected.": "SolioBridge wird zurückgesetzt. Lass die Stromversorgung angeschlossen.",
    "Green · Running": "Grün · In Betrieb", "Amber · Starting or setup": "Gelb · Start oder Einrichtung",
    "Red · Check gateway": "Rot · Gateway prüfen", "Blue · Test": "Blau · Test",
    "Unavailable": "Nicht verfügbar", "Available": "Verfügbar", "Amber · Reset warning": "Gelb · Warnung vor dem Zurücksetzen",
    "Red · Reset": "Rot · Zurücksetzen", "Testing colors": "Farbtest läuft", "Testing red, green and blue.": "Rot, Grün und Blau werden getestet.",
    "Wait for the current button action or light test to finish.": "Warte, bis die Tastenaktion oder der Lichttest abgeschlossen ist.",
    "LED test unavailable.": "LED-Test nicht verfügbar.", "Test tone played.": "Testton abgespielt.",
    "Check the speaker or try again shortly.": "Prüfe den Lautsprecher oder versuche es gleich erneut.",
    "Panel preference saved.": "Geräteeinstellung gespeichert.", "Unavailable panel action.": "Gerätefunktion nicht verfügbar.",
    "Please wait and try again.": "Bitte warte und versuche es erneut.", "Password service unavailable.": "Passwortdienst nicht verfügbar.",
    "Check your current password and choose a different new password.": "Prüfe dein aktuelles Passwort und wähle ein anderes neues Passwort.",
    "Working…": "Wird bearbeitet…", "Backup downloaded. Keep this file private.": "Sicherung heruntergeladen. Bewahre die Datei vertraulich auf.",
    "Diagnostics downloaded.": "Diagnose heruntergeladen.", "Gateway unavailable.": "Gateway nicht verfügbar.",
    "Choose a JSON backup up to 8 MiB.": "Wähle eine JSON-Sicherung mit höchstens 8 MiB.",
    "Restore backup?": "Sicherung wiederherstellen?", "Restore": "Wiederherstellen",
    "Replaces gateway settings and Zigbee data. Zigbee2MQTT will restart.": "Ersetzt Gateway-Einstellungen und Zigbee-Daten. Zigbee2MQTT startet neu.",
    "Invalid JSON backup.": "Ungültige JSON-Sicherung.", "Use an intact backup from this bridge.": "Verwende eine intakte Sicherung dieser Bridge.",
    "Check the coordinator and Zigbee2MQTT files before backing up.": "Prüfe vor der Sicherung den Koordinator und die Zigbee2MQTT-Dateien.",
    "Invalid Zigbee backup or coordinator identity.": "Ungültige Zigbee-Sicherung oder falscher Koordinator.",
    "Backup restored. Gateway restarting.": "Sicherung wiederhergestellt. Das Gateway startet neu.",
    "Restore interrupted. Reboot to finish.": "Wiederherstellung unterbrochen. Starte die Bridge neu, um sie abzuschließen.",
    "Backup unavailable.": "Sicherung nicht verfügbar.", "Unknown backup format": "Unbekanntes Sicherungsformat",
    "Another operation is in progress": "Ein anderer Vorgang läuft", "Request too large": "Anfrage zu groß",
    "Settings saved.": "Einstellungen gespeichert.", "Settings saved until reboot.": "Einstellungen bis zum Neustart gespeichert.",
    "Service restarted": "Dienst neu gestartet", "Stopped until next boot": "Bis zum nächsten Start angehalten",
    "Check the settings and disk space.": "Prüfe die Einstellungen und den Speicherplatz.",
    "Save with the local broker enabled first.": "Aktiviere zuerst den lokalen Broker und speichere die Einstellungen.",
    "Broker accepted the connection.": "Der Broker hat die Verbindung angenommen.",
    "Connection failed. Check address and credentials.": "Verbindung fehlgeschlagen. Prüfe Adresse und Zugangsdaten.",
    "Use a simple base topic.": "Verwende ein einfaches Basisthema.", "Invalid serial path.": "Ungültiger serieller Pfad.",
    "Use DHCP and a Zigbee2MQTT mode on the bridge.": "Verwende auf der Bridge DHCP und einen Zigbee2MQTT-Modus.",
    "Invalid request": "Ungültige Anfrage", "Invalid user": "Ungültiger Benutzername", "Invalid password": "Ungültiges Passwort",
    "Invalid server": "Ungültiger Server", "Invalid topic": "Ungültiges Thema", "Invalid port": "Ungültiger Anschluss",
    "Invalid MQTT URL.": "Ungültige MQTT-URL.", "Gateway offline.": "Gateway offline.",
    "Radio service unavailable.": "Funkdienst nicht verfügbar.",
  };
  function translatePage(html, cookie = "") {
    if (!/(?:^|;\s*)__Host-language=de(?:;|$)/.test(cookie)) return html;
    return html.replace('<html lang="en">', '<html lang="de">')
      .replace('lang="en" aria-pressed="true"', 'lang="en" aria-pressed="false"')
      .replace('lang="de" aria-pressed="false"', 'lang="de" aria-pressed="true"')
      .replace(/>([^<>]+)</g, (_, text) => ">" + (de[text.trim()] ?? text.split(" · ").map(s =>
        Object.hasOwn(de, s.trim()) ? de[s.trim()] : s).join(" · ")) + "<");
  }
  if (typeof window === "undefined") { module.exports = { translatePage }; return; }
  const secure = location.protocol === "https:";
  const german = secure ? /(?:^|;\s*)__Host-language=de(?:;|$)/.test(document.cookie) :
    localStorage.getItem("language") === "de";
  window.searchTerms = german ? {
    overview: "startseite status zusammenfassung",
    general: "sprache deutsch englisch lokaler name hostname adresse uhrzeit uhr datum zeitzone zeitserver synchronisierung cpu leistung frequenz höchstleistung ausgewogen energiesparen manuell",
    network: "wlan wi-fi funknetz kabel netzwerkname verbindung sicherheit verschlüsselung mac adresse ip-adresse statisch automatisch",
    panel: "statuslicht led farben taste knopf lautsprecher lautstärke stummschalten stumm sprachansagen testton signalton",
    security: "api token zugriff integration ssh schlüssel fernzugriff konsole anmeldung root-anmeldung administratorpasswort passwort ändern kennwort zugang",
    gateway: "aktualisieren aktualisierung automatisch zeitplan zigbee koordinator funkmodul serieller anschluss basisthema geräte koppeln erkennung",
    mqtt: "lokaler broker server anzeigename umbenennen basisthema benutzername zugangsdaten verbindung testen bridge steuerung home assistant erkennung",
    bluetooth: "ble bthome sensoren geräte suchen temperatur luftfeuchtigkeit schlüssel",
    matter: "geräte teilen koppeln kopplung qr code endpunkte schalter funktaster taste temperatur luftfeuchtigkeit licht leuchte farbe dimmen kontakt belegung beleuchtungsstärke lux",
    backup: "sicherung wiederherstellung wiederherstellen datei herunterladen gerätedatenbank netzwerkschlüssel",
    diagnostics: "systeminformationen hardware speicher temperatur prozessor auslastung protokoll dienststatus",
    updates: "aktualisierung aktualisieren version veröffentlichungen paket offline automatisch zeitplan uhrzeit",
    activity: "aktivität protokoll ereignisse meldungen",
  } : {};
  window.setLanguage = lang => {
    if (!["de", "en"].includes(lang)) return;
    if (secure) document.cookie = "__Host-language=" + lang + "; Path=/; Secure; SameSite=Strict; Max-Age=31536000";
    else localStorage.setItem("language", lang);
    location.reload();
  };
  window.tr = s => {
    if (!german || typeof s !== "string") return s;
    const key = s.trim().replace(/\s+/g, " ");
    for (const map of [de, window.deNetwork, window.deSensors, window.deUpdates])
      if (map && Object.hasOwn(map, key)) return s.replace(s.trim(), map[key]);
    return dynamic(s);
  };
  function dynamic(s) {
    return s
      .replace(/^(\d+) MiB available$/, "$1 MiB verfügbar")
      .replace(/^(\d+) of (\d+) MiB free$/, "$1 von $2 MiB frei")
      .replace(/^(\d+) devices$/, "$1 Geräte").replace(/^1 device$/, "1 Gerät")
      .replace(/^Retry in (\d+)s$/, "Neuer Versuch in $1 s")
      .replace(/^(\d+) s to confirm$/, "Noch $1 s zum Bestätigen")
      .replace(/^Verify (Ethernet|Wi-Fi) settings$/, (_, link) => window.tr(link) + "-Einstellungen prüfen")
      .replace(/^Connect (Ethernet|Wi-Fi) before changing its address\.$/, (_, link) => "Verbinde zuerst " + window.tr(link) + ", um die Adresse zu ändern.")
      .replace(/^Open ([\d.]+) ↗$/, "$1 öffnen ↗");
  }
  if (!german) return;
  document.documentElement.lang = "de";
  function translate(node) {
    if (node.nodeType === 3) {
      if (!node.parentElement || node.parentElement.closest("script,style,svg,code,bdi,#wifiName,[data-ssid],#logs td:not([colspan]),[translate=no]")) return;
      const translated = window.tr(node.data);
      if (translated !== node.data) node.data = translated;
    } else if (node.nodeType === 1) {
      for (const attr of ["aria-label","placeholder","title"]) {
        if (!node.hasAttribute(attr)) continue;
        const old = node.getAttribute(attr), value = window.tr(old);
        if (old !== value) node.setAttribute(attr, value);
      }
      for (const child of node.childNodes) translate(child);
    }
  }
  translate(document.body);
  new MutationObserver(records => {
    for (const event of records) {
      if (event.type === "childList") { for (const node of event.addedNodes) translate(node); }
      else translate(event.target);
    }
  }).observe(document.body, { childList: true, subtree: true, characterData: true,
    attributes: true, attributeFilter: ["aria-label", "placeholder", "title"] });
})();
