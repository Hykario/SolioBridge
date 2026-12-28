"""Build the portable Windows executable from reviewed public inputs only."""

from pathlib import Path
import subprocess
import sys

import bridge_trial
from installer import check_transport
from installer_bundle import INPUTS, checksum

HELPERS = ("bridge_backup.cjs", "p6-write.sh", "p8-write.sh")


def verify_package(exe, root):
    """Inspect the frozen payload before publishing its checksum."""
    import _ssl
    import pefile
    from PyInstaller.archive.readers import CArchiveReader

    with pefile.PE(str(exe), fast_load=True) as image:
        if (
            image.FILE_HEADER.Machine != pefile.MACHINE_TYPE["IMAGE_FILE_MACHINE_AMD64"]
            or image.OPTIONAL_HEADER.Subsystem
            != pefile.SUBSYSTEM_TYPE["IMAGE_SUBSYSTEM_WINDOWS_GUI"]
        ):
            raise SystemExit("Expected an AMD64 Windows desktop executable.")
    archive = CArchiveReader(str(exe))
    modules = archive.open_embedded_archive("PYZ.pyz")
    for name in (
        "installer installer_bundle installer_build installer_web bridge_trial bridge_macs "
        "bridge_backup bridge_flash bridge_data bridge_clone verify_backup check_lan_boot "
        "tkinter tkinter.ttk tkinter.dialog tkinter.filedialog tkinter.commondialog tkinter.messagebox "
        "serial serial.serialwin32 serial.win32 serial.tools.list_ports serial.tools.list_ports_windows ssl"
    ).split():
        if not modules.extract(name, raw=True):
            raise SystemExit(f"Empty installer module {name}")
    for name in (
        "installer_ui",
        f"python{sys.version_info.major}{sys.version_info.minor}.dll",
        "pyi_rth__tkinter",
        "_tkinter.pyd",
        "tcl86t.dll",
        "tk86t.dll",
        r"_tcl_data\init.tcl",
        r"_tk_data\tk.tcl",
        r"_tk_data\ttk\ttk.tcl",
    ):
        if not archive.extract(name):
            raise SystemExit(f"Empty installer component {name}")
    # Confirm the frozen TLS libraries are the ones that passed the PSK check.
    check_transport()
    files = {str(Path(name)): root / name for name in INPUTS}
    files.update({name: root / "linux" / name for name in HELPERS})
    for name in ("_ssl.pyd", "libssl-3.dll", "libcrypto-3.dll"):
        files[name] = Path(_ssl.__file__).with_name(name)
    for name, source in files.items():
        if archive.extract(name) != source.read_bytes():
            raise SystemExit(f"Installer payload mismatch for {name}")


def main():
    if sys.platform != "win32":
        raise SystemExit("Package the Windows application on Windows.")
    root = Path(__file__).resolve().parents[1]
    dist = root / "dev/work/linux/distribution"
    work = root / "dev/work/linux/installer-build"
    work.mkdir(parents=True, exist_ok=True)
    bridge_trial.load_public()
    flags = []
    for name in INPUTS:
        path = root / name
        if not path.is_file() or path.resolve() != path:
            raise SystemExit(f"Missing regular installer input {name}")
        flags.extend(["--add-data", f"{path}:{Path(name).parent.as_posix()}"])
    # The frozen Python modules also load the wire helpers beside __file__.
    for name in HELPERS:
        flags.extend(["--add-data", f"{root / 'linux' / name}:."])
    subprocess.run(
        [
            sys.executable,
            "-m",
            "PyInstaller",
            "--onefile",
            "--windowed",
            "--noconfirm",
            "--noupx",
            "--clean",
            "--name",
            "SolioBridge-Installer",
            "--distpath",
            dist,
            "--workpath",
            work,
            "--specpath",
            work,
            *flags,
            root / "linux/installer_ui.py",
        ],
        cwd=work,
        check=True,
    )
    exe = dist / "SolioBridge-Installer.exe"
    verify_package(exe, root)
    (dist / "SHA256SUMS").write_text(
        f"{checksum(exe)}  {exe.name}\n", encoding="ascii", newline="\n"
    )
    print(exe)


if __name__ == "__main__":
    main()
