# SolioBridge 1.0.1

[Download the Windows installer and checksums](https://github.com/Hykario/SolioBridge/releases/tag/v1.0.1) · [Install](install.md) · [Upgrade](../linux/recovery.md#signed-github-updates) · [Restore SONOFF](restore.md#restore-sonoff)

## What changed

- **SONOFF recovery** can use an older backup from the same bridge after a larger SolioBridge update. The installer checks the installed image and all remaining bytes before restoring the original data. It verifies the full 480 MiB disk after writing.
- **Start SONOFF restore** is the only confirmation. When SolioBridge data exists, the installer saves an encrypted `soliobridge-backup.json` alongside the raw snapshot before writing. Keep the private archive for [same-bridge import after reinstalling](restore.md#soliobridge-backup-files). A failed export stops the restore.
- **Stock firmware** checks recognize complete radio file sets for SONOFF V1.1.0, V1.2.0 and V1.3.0. New backups record the original version when available. V1.1.0 was tested on board V1.1. V1.2.0 and V1.3.0 were checked offline.
- **Dashboard updates** show when to retry after GitHub limits requests.

## Before updating

Keep the latest private backup and use a PC, UART and Ethernet for the personalized upgrade. The signed archive contains public build inputs. Never flash it directly. The standard installer excludes the experimental Matter runtime.

[Hardware test record](usb-flash.md#firmware-readiness-check) · [License](../LICENSE) · [Corresponding sources](../licensing/README.md) · [Previous release](release-1.0.0.md)
