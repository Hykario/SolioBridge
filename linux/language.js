"use strict";
// One catalog for the script-free HTTPS enrollment pages and the dashboard.
(() => {
  const de = {
    "Used for the dashboard and Zigbee2MQTT.": "Für das Dashboard und Zigbee2MQTT.",
    "Change": "Ändern", "Done": "Fertig", "SSH access": "SSH-Zugang",
    "Saved": "Gespeichert", "Waiting": "Warten", "Setup": "Einrichtung", "Enabled": "Aktiv",
    "Open a terminal on the bridge from your local network. Port 22 is closed.": "Öffne ein Terminal im lokalen Netzwerk. Port 22 ist geschlossen.",
    "Local network only · Port 22 · Root login blocked": "Nur im lokalen Netzwerk · Port 22 · Root-Anmeldung gesperrt",
    "Port 22 stays closed until you enable SSH.": "Port 22 bleibt geschlossen, bis du SSH aktivierst.",
    "SSH cannot listen yet. Check the network and port 22.": "SSH ist noch nicht erreichbar. Prüfe das Netzwerk und Port 22.",
    "Connect from a terminal": "Im Terminal verbinden", "Copy command": "Befehl kopieren", "Copy": "Kopieren",
    "Command copied.": "Befehl kopiert.", "Command selected. Use your device’s copy action.": "Befehl markiert. Kopiere ihn auf deinem Gerät.",
    "Verify the bridge fingerprint": "Fingerabdruck der Bridge prüfen",
    "On your first connection, check that the Ed25519 fingerprint matches the one below.": "Vergleiche bei der ersten Verbindung den Ed25519-Fingerabdruck mit dem folgenden Wert.",
    "Sign-in methods": "Anmeldemethoden", "Enable SSH": "SSH aktivieren",
    "Sign in as solio with either a public key or the SSH password.": "Melde dich als solio mit einem Schlüssel oder dem SSH-Passwort an.",
    "Sign in as solio with the SSH password.": "Melde dich als solio mit dem SSH-Passwort an.",
    "Sign in as solio with an authorized public key.": "Melde dich als solio mit einem autorisierten Schlüssel an.",
    "Choose one or both methods for the solio account. Root login is blocked.": "Wähle eine oder beide Methoden für solio. Die Anmeldung als root ist gesperrt.",
    "Saved methods are kept when SSH is off.": "Die Anmeldemethoden bleiben auch bei deaktiviertem SSH gespeichert.",
    "Add a key or set a password to continue.": "Füge einen Schlüssel hinzu oder lege ein Passwort fest.",
    "Public keys": "Öffentliche Schlüssel", "Add key": "Hinzufügen", "Remove": "Entfernen",
    "Add an Ed25519 key from your computer.": "Füge einen Ed25519-Schlüssel von deinem Computer hinzu.",
    "Add a public key": "Öffentlichen Schlüssel hinzufügen", "Key name": "Schlüsselname", "Work laptop": "Arbeitslaptop",
    "Ed25519 public key": "Öffentlicher Ed25519-Schlüssel",
    "Paste one line from a .pub file. Never paste your private key.": "Füge eine Zeile aus einer .pub-Datei ein. Nutze niemals deinen privaten Schlüssel.",
    "SSH password": "SSH-Passwort", "New SSH password": "Neues SSH-Passwort", "Save password": "Passwort speichern",
    "Separate from the administrator password.": "Unabhängig vom Administratorpasswort.",
    "Set a separate password for solio.": "Lege ein eigenes Passwort für solio fest.",
    "Set password": "Passwort festlegen", "Set SSH password": "SSH-Passwort festlegen", "Change SSH password": "SSH-Passwort ändern",
    "Use 15–128 characters for solio. Your dashboard password stays the same.": "Verwende 15–128 Zeichen für solio. Dein Dashboard-Passwort bleibt gleich.",
    "Turn off SSH?": "SSH deaktivieren?", "Turn off SSH": "SSH deaktivieren",
    "Active SSH sessions will end. Saved sign-in methods will be kept.": "Aktive SSH-Sitzungen werden beendet. Die Anmeldemethoden bleiben gespeichert.",
    "Remove public key?": "Öffentlichen Schlüssel entfernen?", "Remove SSH password?": "SSH-Passwort entfernen?",
    "Removing the last sign-in method turns off SSH and ends active sessions.": "Das Entfernen der letzten Anmeldemethode deaktiviert SSH und beendet aktive Sitzungen.",
    "This sign-in method will stop working. Active SSH sessions will end.": "Diese Anmeldemethode entfällt. Aktive SSH-Sitzungen werden beendet.",
    "Remove and turn off SSH": "Entfernen und SSH deaktivieren",
    "SSH settings changed. Try again.": "Die SSH-Einstellungen haben sich geändert. Versuche es erneut.",
    "Set a password or add a public key first.": "Lege zuerst ein Passwort fest oder füge einen öffentlichen Schlüssel hinzu.",
    "SSH enabled.": "SSH aktiviert.", "SSH disabled.": "SSH deaktiviert.",
    "SSH sign-in password saved.": "SSH-Passwort gespeichert.", "SSH sign-in password removed.": "SSH-Passwort entfernt.",
    "Enter a key name and one Ed25519 public key.": "Gib einen Namen und einen öffentlichen Ed25519-Schlüssel ein.",
    "Remove a key before adding another.": "Entferne zuerst einen Schlüssel.",
    "This public key is already listed.": "Dieser öffentliche Schlüssel ist bereits eingetragen.",
    "SSH public key added.": "SSH-Schlüssel hinzugefügt.", "SSH public key removed.": "SSH-Schlüssel entfernt.",
    "SSH key not found.": "SSH-Schlüssel nicht gefunden.", "Invalid SSH action.": "Ungültige SSH-Aktion.",
    "Last sign-in method removed. SSH disabled.": "Letzte Anmeldemethode entfernt. SSH deaktiviert.",
    "SSH unavailable.": "SSH nicht verfügbar.", "Cannot apply SSH settings.": "SSH-Einstellungen konnten nicht übernommen werden.",
    "Sign in · SolioBridge": "Anmelden · SolioBridge",
    "Sign in to SolioBridge": "Bei SolioBridge anmelden",
    "Sign in to Zigbee2MQTT": "Bei Zigbee2MQTT anmelden",
    "Use your bridge password to access the dashboard and Zigbee2MQTT.": "Mit deinem Bridge-Passwort öffnest du das Dashboard und Zigbee2MQTT.",
    "Bridge password": "Bridge-Passwort", "Sign in": "Anmelden", "Sign out": "Abmelden",
    "Incorrect password. Try again.": "Falsches Passwort. Versuche es erneut.",
    "Cancel setup": "Einrichtung abbrechen", "Set up SolioBridge": "SolioBridge einrichten",
    "Step 1 of 3": "Schritt 1 von 3", "Step 2 of 3": "Schritt 2 von 3", "Step 3 of 3": "Schritt 3 von 3",
    "Welcome to SolioBridge": "Willkommen bei SolioBridge",
    "After a factory reset, you’ll need to confirm this browser using the button on your bridge. Then you can choose a new password.": "Bestätige diesen Browser nach dem Zurücksetzen mit der Taste an deiner Bridge. Danach kannst du ein neues Passwort festlegen.",
    "Start setup": "Einrichtung starten", "Confirm on your bridge": "An der Bridge bestätigen",
    "Tap the bridge button": "Drücke kurz die Taste der Bridge",
    "While the light flashes blue, press and release the button once. You have 60 seconds from starting setup. This page updates automatically.": "Drücke die Taste kurz, während das Licht blau blinkt. Du hast ab dem Start der Einrichtung 60 Sekunden Zeit. Diese Seite aktualisiert sich automatisch.",
    "Setup expired": "Zeit für die Einrichtung abgelaufen",
    "Your password wasn’t saved. Start again and confirm this browser on the bridge.": "Dein Passwort wurde nicht gespeichert. Starte erneut und bestätige diesen Browser an der Bridge.",
    "Create your password": "Passwort festlegen",
    "Use 15–128 characters for SolioBridge and Zigbee2MQTT. You have five minutes to finish setup.": "Verwende 15–128 Zeichen für SolioBridge und Zigbee2MQTT. Du hast fünf Minuten Zeit, um die Einrichtung abzuschließen.",
    "New password": "Neues Passwort", "Repeat password": "Passwort wiederholen",
    "The passwords don’t match. Try again.": "Die Passwörter stimmen nicht überein. Versuche es erneut.",
    "Enter 15–128 characters without control characters.": "Gib 15–128 Zeichen ohne Steuerzeichen ein.",
    "Save and sign in": "Speichern und anmelden", "Setup in progress": "Einrichtung läuft",
    "Another browser is setting up this bridge": "Diese Bridge wird in einem anderen Browser eingerichtet",
    "Leave the button alone. Continue there or wait for that setup request to expire.": "Drücke die Taste nicht. Fahre im anderen Browser fort oder warte, bis die Anfrage abläuft.",
    "Please wait": "Bitte warten", "One moment": "Einen Moment",
    "Waiting for the password service. This page will retry automatically.": "Der Passwortdienst startet. Diese Seite versucht es automatisch erneut.",
    "Service unavailable. Retrying in five seconds.": "Dienst nicht verfügbar. Neuer Versuch in fünf Sekunden.",
    "Language": "Sprache", "Device": "Gerät", "Overview": "Übersicht", "Network": "Netzwerk",
    "Settings": "Einstellungen", "General": "Allgemein", "Integrations": "Integrationen",
    "Lights & sound": "Licht & Ton", "Backup & restore": "Sichern & Wiederherstellen",
    "Activity log": "Aktivitätsprotokoll", "Updates": "Updates", "Maintenance": "Wartung",
    "Bridge navigation": "Bridge-Navigation", "Search settings": "Einstellungen suchen",
    "Open menu": "Menü öffnen", "Close menu": "Menü schließen",
    "No matching settings": "Keine passenden Einstellungen", "Settings overview": "Einstellungsübersicht",
    "All details": "Alle Details", "Date & time": "Datum & Uhrzeit", "Local name": "Lokaler Name",
    "Status light & button": "Statuslicht & Taste", "Gateway info": "Gateway-Info",
    "Assignment": "Zuweisung", "Active": "Aktiv", "Disconnected": "Getrennt",
    "Muted": "Stumm", "Encrypted": "Verschlüsselt", "Encrypted backup": "Verschlüsselte Sicherung",
    "Local access": "Lokaler Zugriff", "Local access only": "Nur lokaler Zugriff",
    "Hardware unavailable": "Hardware nicht verfügbar", "Restart bridge": "Bridge neu starten",
    "Restarting bridge…": "Bridge wird neu gestartet…",
    "Reconnect to restart the bridge.": "Verbinde dich erneut, um die Bridge neu zu starten.",
    "Restart requires a secure dashboard connection.": "Zum Neustart ist eine sichere Verbindung zum Dashboard erforderlich.",
    "Restart is unavailable during a RAM trial.": "Im RAM-Testbetrieb ist kein Neustart möglich.",
    "RAM trial": "RAM-Testbetrieb",
    "Saved Zigbee2MQTT data is unavailable. Leave onboarding untouched. Restart is disabled.":
      "Gespeicherte Zigbee2MQTT-Daten sind nicht verfügbar. Lass die Ersteinrichtung unverändert. Der Neustart ist deaktiviert.",
    "Wait for the current action to finish.": "Warte, bis der aktuelle Vorgang abgeschlossen ist.",
    "Restart the bridge now? Both web apps will disconnect.": "Bridge jetzt neu starten? Die Verbindung zu beiden Web-Apps wird getrennt.",
    "Rebooting": "Neustart läuft", "Persistent Ethernet profile required.": "Ein dauerhaft gespeichertes Ethernet-Profil ist erforderlich.",
    "Logs": "Protokolle", "Dark mode": "Dunkler Modus", "Light mode": "Heller Modus",
    "Open Zigbee2MQTT": "Zigbee2MQTT öffnen", "Resources": "Ressourcen", "CPU load": "CPU-Last",
    "Memory": "Arbeitsspeicher", "Data disk": "Datenträger", "Chip temperature": "Chiptemperatur",
    "Connecting": "Verbindung wird hergestellt", "Connecting…": "Verbindung wird hergestellt…",
    "Waiting for data": "Warte auf Daten", "Recent activity": "Letzte Ereignisse", "Pause": "Pausieren",
    "Paused": "Pausiert", "Resume": "Fortsetzen", "View all logs": "Alle Protokolle anzeigen",
    "Filter logs": "Protokolle filtern", "Filter by time, source or message…": "Nach Zeit, Quelle oder Nachricht filtern…",
    "Service events": "Dienstereignisse", "Source": "Quelle", "Message": "Nachricht",
    "Service controls": "Dienststeuerung", "Restart": "Neu starten", "Stop": "Anhalten",
    "IPv4 settings": "IPv4-Einstellungen", "Address assignment": "Adressvergabe", "Automatic (DHCP)": "Automatisch (DHCP)",
    "Static address": "Statische Adresse", "IPv4 address": "IPv4-Adresse", "Prefix length or mask": "Präfixlänge oder Maske",
    "Gateway (optional)": "Gateway (optional)", "DNS servers (optional)": "DNS-Server (optional)",
    "Open SolioBridge at the new address and confirm within 90 seconds. Otherwise the previous settings return automatically.": "Öffne SolioBridge unter der neuen Adresse und bestätige sie innerhalb von 90 Sekunden. Sonst gelten wieder die vorherigen Einstellungen.",
    "Apply IPv4 settings": "IPv4-Einstellungen übernehmen", "Cancel": "Abbrechen",
    "Keep these settings": "Einstellungen behalten", "Coordinator mode": "Koordinatormodus", "Service": "Dienst",
    "Zigbee2MQTT setup": "Zigbee2MQTT einrichten", "Standalone Zigbee2MQTT": "Eigenständiges Zigbee2MQTT",
    "Saved Zigbee2MQTT configuration": "Gespeicherte Zigbee2MQTT-Konfiguration",
    "Reopen Zigbee2MQTT setup": "Zigbee2MQTT-Einrichtung erneut öffnen",
    "Zigbee2MQTT is configured. Saving keeps your existing network and applies only changed settings.": "Zigbee2MQTT ist eingerichtet. Beim Speichern bleibt dein Netzwerk erhalten. Nur geänderte Einstellungen werden übernommen.",
    "Saving will reopen Zigbee2MQTT setup.": "Beim Speichern wird die Zigbee2MQTT-Einrichtung erneut geöffnet.",
    "Network coordinator · TCP": "Netzwerkkoordinator · TCP", "Ember serial port": "Serieller Ember-Anschluss",
    "115200 baud · Built-in MG24 radio on /dev/ttyS8": "115200 Baud · Integriertes MG24-Funkmodul an /dev/ttyS8",
    "MQTT broker": "MQTT-Broker", "Run Mosquitto on this gateway": "Mosquitto auf diesem Gateway ausführen",
    "Server URL": "Server-URL", "Username": "Benutzername", "Password": "Passwort",
    "Clear saved password": "Gespeichertes Passwort löschen", "Base topic": "Basisthema",
    "Home Assistant discovery": "Automatische Erkennung für Home Assistant",
    "DNS server": "DNS-Server", "Wi-Fi": "WLAN", "Off": "Aus", "On": "Ein", "Enable Wi-Fi": "WLAN aktivieren",
    "Open setup network ·": "Offenes Einrichtungsnetz ·",
    "With Ethernet and Wi-Fi disconnected, the bridge hosts this network at 192.168.4.1. Connecting to a router closes the setup network. Reopen SolioBridge at its new address.": "Ohne Ethernet- und WLAN-Verbindung stellt die Bridge dieses Netz unter 192.168.4.1 bereit. Sobald die Routerverbindung steht, endet das Einrichtungsnetz. Öffne SolioBridge unter der neuen Adresse.",
    "Wi-Fi network": "WLAN-Netzwerk", "Choose a network": "Netzwerk auswählen", "Other network…": "Anderes Netzwerk…",
    "Scan Wi-Fi networks": "WLAN-Netzwerke suchen", "Scan": "Suchen", "Network name (SSID)": "Netzwerkname (SSID)",
    "Security": "Sicherheit", "Open": "Offen", "Wi-Fi password": "WLAN-Passwort", "Connect": "Verbinden",
    "Forget network": "Netzwerk entfernen", "Enable Bluetooth": "Bluetooth aktivieren", "Scan for BLE devices": "BLE-Geräte suchen",
    "Nearby Bluetooth Low Energy devices": "Bluetooth-Low-Energy-Geräte in der Nähe", "Test connection": "Verbindung testen",
    "Local Matter bridge": "Lokale Matter-Bridge", "Add to Matter": "Zu Matter hinzufügen",
    "Experimental. Share up to 16 Zigbee switches, smart buttons or temperature and humidity readings with a Matter controller.": "Experimentell. Teile bis zu 16 Zigbee-Schalter, Funktaster oder Temperatur- und Luftfeuchtigkeitswerte mit einem Matter-Controller.",
    "Select a switch, button or sensor reading": "Schalter, Taster oder Messwert auswählen",
    "Pair controller": "Controller koppeln", "Cancel pairing": "Kopplung abbrechen", "Retry Matter": "Matter erneut starten",
    "Save & restart": "Speichern und neu starten", "Device button": "Gerätetaste",
    "To toggle the status light, hold for 2 seconds and release before 5 seconds.": "Zum Umschalten des Statuslichts die Taste 2 Sekunden halten und vor 5 Sekunden loslassen.",
    "Status light": "Statuslicht", "button presses since startup": "Tastendrücke seit dem Start",
    "Show status light": "Statuslicht anzeigen", "Read IP address on tap": "IP-Adresse bei kurzem Tastendruck vorlesen",
    "Read IP address": "IP-Adresse vorlesen", "On short press": "Bei kurzem Tastendruck",
    "Speaker volume": "Lautstärke", "Speaker ready": "Lautsprecher bereit",
    "Voice prompts available": "Sprachansagen verfügbar", "Voice prompts muted": "Sprachansagen stumm",
    "Voice prompts unavailable": "Sprachansagen nicht verfügbar",
    "Test LED colors": "LED-Farben testen", "Play test tone": "Testton abspielen",
    "Factory reset with the physical button": "Mit der Gerätetaste zurücksetzen",
    "Reset erases SolioBridge settings, Wi-Fi credentials, SSH access, dashboard access, Zigbee2MQTT files and MQTT data. It preserves firmware, original SONOFF files, the Zigbee coordinator and hardware addresses.": "Beim Zurücksetzen werden SolioBridge-Einstellungen, WLAN-Zugangsdaten, SSH-Zugang, Dashboard-Zugang, Zigbee2MQTT-Dateien und MQTT-Daten gelöscht. Firmware, SONOFF-Originaldateien, Zigbee-Koordinator und Hardwareadressen bleiben erhalten.",
    "Hold the button past the amber warning at 5 seconds. When the light flashes red at 10 seconds, release and tap once within 15 seconds to confirm. Let the timer expire to cancel.": "Halte die Taste auch nach dem gelben Warnlicht bei 5 Sekunden gedrückt. Wenn das Licht nach 10 Sekunden rot blinkt, lass los und drücke die Taste innerhalb von 15 Sekunden einmal kurz zur Bestätigung. Warte zum Abbrechen, bis die Zeit abläuft.",
    "After reset, select Start setup in your browser. Tap the button when the light flashes blue, then choose your new password.": "Wähle nach dem Zurücksetzen im Browser „Einrichtung starten“. Drücke bei blau blinkendem Licht kurz die Taste und lege ein neues Passwort fest.",
    "Administrator password": "Administratorpasswort", "Current password": "Aktuelles Passwort", "Change password": "Passwort ändern",
    "Use 15–128 characters. Changing your password signs everyone out of both web apps.": "Verwende 15–128 Zeichen. Die Änderung meldet alle Benutzer von beiden Web-Apps ab.",
    "Backup and restore": "Sichern und Wiederherstellen", "Download backup": "Sicherung herunterladen",
    "View Zigbee2MQTT files": "Zigbee2MQTT-Dateien anzeigen",
    "Configuration": "Konfiguration", "Device database": "Gerätedatenbank",
    "Coordinator backup": "Koordinatorsicherung", "Last known states (if present)": "Letzte bekannte Zustände (falls vorhanden)",
    "Save gateway settings and Zigbee2MQTT data together. Restore the file on this bridge with its original coordinator.": "Sichere die Gateway-Einstellungen und Zigbee2MQTT-Daten gemeinsam. Stelle die Datei auf dieser Bridge mit dem ursprünglichen Koordinator wieder her.",
    "Backup and restore require persistent storage.": "Für Sicherung und Wiederherstellung ist dauerhafter Speicher erforderlich.",
    "The encrypted backup includes gateway settings and the saved MG24 network, devices and keys. Zigbee2MQTT pauses briefly. Restore on this bridge with its original HTTPS key. Keep the file private. Wi-Fi, Bluetooth, SSH, administrator access and retained messages are excluded.": "Die verschlüsselte Sicherung enthält Gateway-Einstellungen und das gespeicherte MG24-Netz mit Geräten und Schlüsseln. Zigbee2MQTT pausiert kurz. Stelle die Daten auf dieser Bridge mit ihrem ursprünglichen HTTPS-Schlüssel wieder her. Bewahre die Datei vertraulich auf. WLAN, Bluetooth, SSH, Administratorzugang und gespeicherte MQTT-Nachrichten sind ausgenommen.",
    "Restore file": "Datei wiederherstellen", "Diagnostics": "Diagnose", "Download diagnostics": "Diagnose herunterladen",
    "Download software versions, service status and recent event categories. Device names, addresses and raw messages are omitted.": "Lade Softwareversionen, Dienststatus und Kategorien der letzten Ereignisse herunter. Gerätenamen, Adressen und Originalmeldungen bleiben privat.",
    "Update Zigbee2MQTT": "Zigbee2MQTT aktualisieren",
    "Bridge firmware": "Bridge-Firmware", "Board": "Platine",
    "Skip to content": "Zum Inhalt", "Time": "Zeit", "Updated every 2.5 s": "Alle 2,5 s aktualisiert",
    "Last known values": "Letzte bekannte Werte",
    "Radio": "Funkmodul", "Auto restarts": "Automatische Neustarts",
    "Stopped": "Angehalten", "Stopping": "Wird beendet", "Starting": "Wird gestartet",
    "Opening radio": "Funkmodul wird geöffnet", "Setup ready": "Bereit zur Einrichtung", "Running": "Läuft",
    "Configuration error": "Konfigurationsfehler", "Restart limit": "Neustartlimit erreicht",
    "Retrying": "Neuer Versuch", "Failed": "Fehlgeschlagen", "External": "Extern", "Ready": "Bereit",
    "Persistent data": "Dauerhafte Daten", "App data in RAM": "App-Daten im RAM", "App data": "App-Daten",
    "Settings and Zigbee2MQTT files survive reboot on partition 8.": "Einstellungen und Zigbee2MQTT-Dateien bleiben auf Partition 8 gespeichert.",
    "Settings and Zigbee2MQTT files survive reboot on partition 8. Mosquitto saves retained messages every 30 minutes and on a clean shutdown.": "Einstellungen und Zigbee2MQTT-Dateien bleiben auf Partition 8 gespeichert. Mosquitto speichert Nachrichten mit Retain-Flag alle 30 Minuten und beim geordneten Herunterfahren.",
    "Settings and Zigbee2MQTT files are in RAM. Rebooting clears them.": "Einstellungen und Zigbee2MQTT-Dateien liegen im RAM. Beim Neustart gehen sie verloren.",
    "Private to this bridge · 127.0.0.1:1883": "Nur auf dieser Bridge · 127.0.0.1:1883",
    "Use mqtts:// for encrypted connections.": "Verwende mqtts:// für verschlüsselte Verbindungen.",
    "Save to open Zigbee2MQTT setup. After successful setup, restarts use the native configuration.": "Speichere, um die Einrichtung von Zigbee2MQTT zu öffnen. Nach der Einrichtung verwenden Neustarts die gespeicherte Konfiguration.",
    "Saving applies the serial port and MQTT settings. Starting the radio may change the Zigbee network.": "Beim Speichern werden der serielle Anschluss und die MQTT-Einstellungen übernommen. Beim Starten des Funkmoduls kann sich das Zigbee-Netz ändern.",
    "Open Zigbee2MQTT from Overview to inspect setup. Choose standalone to use your broker settings.": "Öffne Zigbee2MQTT in der Übersicht, um die Einrichtung zu prüfen. Wähle „Eigenständiges Zigbee2MQTT“, um deine Broker-Einstellungen zu verwenden.",
    "Starts Zigbee2MQTT with the saved broker. The lab has no radio, so startup will retry three times.": "Startet Zigbee2MQTT mit dem gespeicherten Broker. Da im Testsystem das Funkmodul fehlt, folgen drei weitere Startversuche.",
    "115200 baud · No physical Zigbee radio attached": "115200 Baud · Kein Zigbee-Funkmodul angeschlossen",
    "Virtual Ethernet": "Virtuelles Ethernet", "QEMU subnet 10.0.2.0/24 · Gateway 10.0.2.2": "QEMU-Subnetz 10.0.2.0/24 · Gateway 10.0.2.2",
    "IPv4 assignment": "IPv4-Zuweisung", "Automatic · DHCP": "Automatisch · DHCP", "Guest address": "Gastadresse",
    "Use 10.0.2.15 or 10.0.2.20–254. Management keeps .15 as an alias.": "Verwende 10.0.2.15 oder 10.0.2.20–254. Für die Verwaltung bleibt .15 als Alias erhalten.",
    "Use 10.0.2.15 or .20–254 and an IPv4 DNS server.": "Verwende 10.0.2.15 oder .20–254 und einen IPv4-DNS-Server.",
    "Network changes take effect after a VM restart. Saving restarts the selected service.": "Netzwerkänderungen gelten nach einem Neustart der VM. Speichern startet den gewählten Dienst neu.",
    "Backups include the MQTT password in plain text. Keep them private.": "Die Sicherungen enthalten das MQTT-Passwort im Klartext. Bewahre sie vertraulich auf.",
    "Backups include the MQTT password in plain text. Keep them private. Zigbee device data and network keys stay on the disk.": "Die Sicherungen enthalten das MQTT-Passwort im Klartext. Bewahre sie vertraulich auf. Zigbee-Gerätedaten und Netzwerkschlüssel bleiben auf dem Datenträger.",
    "Image management": "Image-Verwaltung", "Image ID": "Image-ID", "Active slot": "Aktiver Slot",
    "Power off first. Run these commands from the repository root on the host.": "Schalte zuerst die VM aus. Führe diese Befehle auf dem Host im Stammverzeichnis des Repositorys aus.",
    "Build and boot the alternate slot": "Image für den anderen Slot erstellen und starten",
    "Boot the previous slot": "Vorherigen Slot starten", "Start the active image": "Aktives Image starten",
    "Power off VM": "VM ausschalten", "Power off this VM? Launch it from the host to reconnect.": "Diese VM ausschalten? Starte sie auf dem Host, um die Verbindung wiederherzustellen.",
    "Powering off": "Wird ausgeschaltet", "Not attached": "Nicht angeschlossen",
    "ARM64 · Test fixture": "ARM64 · Testumgebung", "ARM64 · QEMU lab": "ARM64 · QEMU-Testsystem",
    "Test loopback": "Testschleife", "Listening": "Warte auf Verbindung", "Client attached": "Client verbunden",
    "Radio unavailable": "Funkmodul nicht verfügbar", "STATIC": "STATISCH",
    "Settings saved. Restart the VM for network changes.": "Einstellungen gespeichert. Starte die VM neu, damit die Netzwerkänderungen wirksam werden.",
    "Saved · leave blank to keep": "Gespeichert · leer lassen zum Beibehalten", "Optional": "Optional",
    "Bluetooth unavailable": "Bluetooth nicht verfügbar", "Bluetooth disabled": "Bluetooth deaktiviert",
    "Scanning for nearby devices…": "Suche nach Geräten in der Nähe…",
    "Ready for Bluetooth Low Energy scans": "Bereit zur Suche nach BLE-Geräten",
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
    "Replace gateway settings and saved Zigbee data and restart the service?": "Gateway-Einstellungen und gespeicherte Zigbee-Daten ersetzen und den Dienst neu starten?",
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
    general: "sprache deutsch englisch lokaler name hostname adresse uhrzeit uhr datum zeitzone zeitserver synchronisierung",
    network: "wlan wi-fi funknetz kabel netzwerkname verbindung sicherheit verschlüsselung mac adresse ip-adresse statisch automatisch",
    panel: "statuslicht led farben taste knopf lautsprecher lautstärke stummschalten stumm sprachansagen testton signalton",
    security: "ssh schlüssel fernzugriff konsole anmeldung administratorpasswort passwort ändern kennwort zugang",
    gateway: "aktualisieren zigbee koordinator funkmodul serieller anschluss modus basisthema geräte koppeln erkennung einrichtung",
    mqtt: "lokaler broker server benutzername zugangsdaten verbindung testen",
    bluetooth: "ble bthome sensoren geräte suchen temperatur luftfeuchtigkeit schlüssel",
    matter: "geräte teilen koppeln kopplung endpunkte schalter funktaster taste temperatur luftfeuchtigkeit",
    backup: "sicherung wiederherstellung wiederherstellen datei herunterladen gerätedatenbank netzwerkschlüssel",
    diagnostics: "systeminformationen hardware speicher temperatur prozessor auslastung protokoll dienststatus",
    updates: "aktualisierung aktualisieren version veröffentlichungen paket offline",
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
    return s.replace(/^Uptime (\d\d+:\d\d:\d\d)$/, "Betriebszeit $1")
      .replace(/^Anonymous MQTT on host loopback · 127\.0\.0\.1:(\d+)$/, "Anonymes MQTT auf dem Host · 127.0.0.1:$1")
      .replace(/^One TCP client at 127\.0\.0\.1:(\d+)\. Zigbee2MQTT stops while the serial socket is active\.$/, "Ein TCP-Client unter 127.0.0.1:$1. Zigbee2MQTT bleibt während der seriellen Verbindung angehalten.")
      .replace(/^(\d+) MiB available$/, "$1 MiB verfügbar")
      .replace(/^(\d+) of (\d+) MiB free$/, "$1 von $2 MiB frei")
      .replace(/^(\d+) devices$/, "$1 Geräte").replace(/^1 device$/, "1 Gerät")
      .replace(/^Retry in (\d+)s$/, "Neuer Versuch in $1 s")
      .replace(/^(\d+) s to confirm$/, "Noch $1 s zum Bestätigen")
      .replace(/^Verify (Ethernet|Wi-Fi) settings$/, (_, link) => window.tr(link) + "-Einstellungen prüfen")
      .replace(/^Connect (Ethernet|Wi-Fi) before changing its address\.$/, (_, link) => "Verbinde zuerst " + window.tr(link) + ", um die Adresse zu ändern.")
      .replace(/^You reached SolioBridge at (.+)\. Confirm to keep this address\.$/, "SolioBridge ist unter $1 erreichbar. Bestätige, um diese Adresse zu behalten.")
      .replace(/^SolioBridge will be at (https:\/\/[\d.]+\/)\. Choose an unused address\.$/, "SolioBridge wird unter $1 erreichbar sein. Wähle eine freie Adresse.")
      .replace(/^Resident memory\s+·/, "Speicherbelegung ·")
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
