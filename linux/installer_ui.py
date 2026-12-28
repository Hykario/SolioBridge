"""SolioBridge desktop installer. Tk owns the UI, one worker owns the UART."""

import os
from pathlib import Path
import queue
import subprocess
import sys
import threading
import time
import tkinter as tk
from tkinter import filedialog, ttk
import webbrowser

from installer import (
    STEPS,
    HINTS,
    RESTORE_STEPS,
    RESTORE_HINTS,
    Cancelled,
    Install,
    Restore,
    Restored,
    Progress,
    Result,
    Stop,
    build,
    bundle,
    preflight,
    trial,
    web,
)

INK, MUTED, BG, SIDE = "#152e36", "#4f6670", "#f7f9fa", "#112e38"
ACCENT, MINT, ALERT = "#006c5b", "#7fe6be", "#9d4418"
FONT = "Segoe UI" if sys.platform == "win32" else "DejaVu Sans"
RESOURCES = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parents[1]))


def open_local(path):
    if sys.platform == "win32":
        os.startfile(path)
    else:
        subprocess.Popen(["xdg-open", str(path)])


def label(parent, text, size=14, color=INK, bold=False, **kw):
    return tk.Label(
        parent,
        text=text,
        fg=color,
        bg=parent["bg"],
        anchor="w",
        font=(FONT, -size, "bold" if bold else "normal"),
        justify="left",
        bd=0,
        padx=0,
        pady=0,
        **kw,
    )


def button(parent, text, command, primary=False):
    return tk.Button(
        parent,
        text=text,
        command=command,
        font=(FONT, -14, "bold"),
        fg="white" if primary else ACCENT,
        bg=ACCENT if primary else "#e2efed",
        activeforeground="white",
        activebackground="#075747",
        disabledforeground="#98b9b4" if primary else "#688078",
        cursor="hand2",
        relief="flat",
        border=0,
        padx=16,
        pady=10,
    )


def error_message(job, error):
    if isinstance(error, (Stop, web.WebError, build.BuildError)):
        return str(error)
    if isinstance(error, TimeoutError) and job.step == 1:
        return "No matching startup detected. Check TX, RX and GND, then power-cycle at the prompt."
    if isinstance(error, PermissionError):
        return "Check access to the project folder and serial port. Close any other serial program."
    return (RESTORE_HINTS if isinstance(job, Restore) else HINTS)[job.step]


class App:
    def __init__(self, window, scan=True):
        self.window = window
        self.events = queue.Queue()
        self.job = None
        self.started = None
        self.scanning = False
        self.restoring = False
        self.archive = None
        self.builder = tk.StringVar()
        self.port = tk.StringVar()
        self.ready = tk.BooleanVar()
        window.title("SolioBridge Installer")
        window.geometry("884x600")
        window.minsize(860, 584)
        window.configure(bg=BG)
        window.protocol("WM_DELETE_WINDOW", self.close)
        style = ttk.Style()
        style.theme_use("clam")
        style.configure("TCombobox", padding=8, arrowsize=15, bordercolor="#b5c8cb", arrowcolor=INK)
        style.map(
            "TCombobox", fieldbackground=[("readonly", "white")], foreground=[("readonly", INK)]
        )
        style.configure(
            "Horizontal.TProgressbar",
            troughcolor="#dce8e7",
            background=ACCENT,
            borderwidth=0,
            thickness=8,
        )
        side = tk.Frame(window, bg=SIDE, width=258)
        side.pack(side="left", fill="y")
        side.pack_propagate(False)
        header = tk.Frame(side, bg=SIDE)
        header.pack(fill="x", padx=24, pady=(32, 2))
        icon = tk.PhotoImage(master=window, file=str(RESOURCES / "docs/assets/icon.png"))
        self.mark = icon.subsample(6)
        window.iconphoto(True, icon, self.mark)
        tk.Label(header, image=self.mark, bg=SIDE, bd=0).pack(side="left", padx=(0, 10))
        label(header, "SolioBridge", 24, "white", True).pack(side="left")
        label(side, "FIRMWARE INSTALLER", 11, "#a9c5cd", True).pack(
            anchor="w", padx=26, pady=(3, 32)
        )
        self.rows = []
        for i, stage in enumerate(STEPS):
            row = tk.Frame(side, bg=SIDE)
            row.pack(fill="x", padx=24, pady=7)
            badge = label(row, f"{i + 1:02}", 12, MINT, True, width=3)
            badge.pack(side="left", padx=(0, 8))
            name = label(row, stage, 15, "white")
            name.pack(side="left")
            self.rows.append((badge, name))
        label(side, "SONOFF Bridge-MT V1.1\nStock 1.1.0   /   SDK 197", 13, "#a9c5cd").pack(
            side="bottom", anchor="w", padx=25, pady=26
        )
        self.body = tk.Frame(window, bg=BG)
        self.body.pack(expand=True, fill="both", padx=34, pady=30)
        self.setup(scan)
        window.after(100, self.drain)

    def reset(self):
        for widget in self.body.winfo_children():
            widget.destroy()
        self.started = None

    def highlight(self, current):
        for i, (badge, name) in enumerate(self.rows):
            badge.config(
                text="✓" if i < current else f"{i + 1:02}", fg=MINT if i <= current else "#7c9ba6"
            )
            name.config(
                text=(RESTORE_STEPS if self.restoring else STEPS)[i],
                fg="white" if i == current else MINT if i < current else "#abc2cb",
                font=(FONT, -15, "bold" if i == current else "normal"),
            )

    def setup(self, scan=True):
        self.reset()
        self.highlight(0)
        self.ready.set(False)
        body = self.body
        recovery = self.restoring
        header = tk.Frame(body, bg=BG)
        header.pack(fill="x")
        label(
            header, "STOCK RECOVERY" if recovery else "FIRST INSTALLATION", 12, ACCENT, True
        ).pack(side="left")
        self.switch = button(
            header, "Install SolioBridge" if recovery else "Restore SONOFF", self.switch_mode
        )
        self.switch.pack(side="right")
        label(body, "Restore SONOFF" if recovery else "Connect your bridge", 28, INK, True).pack(
            anchor="w", pady=(3, 5)
        )
        label(
            body,
            "Use this bridge’s own latest installation folder. Connect trusted Ethernet with DHCP. Wait for the power prompt."
            if recovery
            else "Use an unmodified Bridge-MT V1.1 on a trusted Ethernet network with DHCP. Keep USB-C power off until prompted.",
            15,
            MUTED,
            wraplength=520,
        ).pack(anchor="w")
        guide = tk.Frame(body, bg="#e3f1ed", padx=16, pady=12)
        guide.pack(fill="x", pady=(16, 14))
        button(guide, "Pad map", self.wiring).pack(side="right", padx=(8, 0))
        label(guide, "3.3 V CH340    →    Bridge", 14, ACCENT, True).pack(anchor="w")
        label(
            guide,
            "TXD → RX1       RXD → TX1       GND → GND\nLeave VCC and the FLASH pads disconnected.",
            13,
            INK,
        ).pack(anchor="w", pady=(5, 0))
        grid = tk.Frame(body, bg=BG)
        grid.pack(fill="x")
        grid.columnconfigure((0, 1), weight=1, uniform="column")
        self.ports, self.builders = [
            ttk.Combobox(grid, state="readonly", textvariable=var, font=(FONT, -14), width=12)
            for var in (self.port, self.builder)
        ]
        second = (
            ("Private backup", button(grid, "Choose folder…", self.choose_archive))
            if recovery
            else ("WSL distribution" if sys.platform == "win32" else "Build host", self.builders)
        )
        for col, (title, widget) in enumerate((("CH340 serial port", self.ports), second)):
            label(grid, title, 13, INK, True).grid(row=0, column=col, sticky="w", pady=(0, 4))
            widget.grid(row=1, column=col, sticky="ew", padx=(0, 10))
            widget.bind("<<ComboboxSelected>>", lambda _: self.enable())
        self.refresh = button(grid, "Refresh", self.scan)
        self.refresh.grid(row=1, column=2)
        self.hint = label(body, "Detecting devices…", 13, MUTED, wraplength=530)
        self.hint.pack(fill="x", pady=(10, 0))
        foot = tk.Frame(body, bg=BG)
        foot.pack(side="bottom", fill="x")
        self.go = button(
            foot, "Check recovery" if recovery else "Install SolioBridge", self.start, True
        )
        self.go.pack(side="right")
        if recovery:
            button(foot, "Recovery guide", self.recovery_help).pack(side="left")
            label(
                body,
                "First, save current data and rehearse the restore. A separate confirmation is required to erase SolioBridge.",
                14,
                ALERT,
                wraplength=520,
            ).pack(side="bottom", fill="x", pady=14)
        else:
            button(foot, "Requirements", self.help).pack(side="left")
            tk.Checkbutton(
                body,
                text="I want to replace the SONOFF system on partition 6 after the backups and tests pass.",
                font=(FONT, -14),
                bg=BG,
                activebackground=BG,
                fg=INK,
                anchor="w",
                justify="left",
                wraplength=480,
                variable=self.ready,
                command=self.enable,
            ).pack(side="bottom", fill="x", pady=(8, 17))
        self.enable()
        if scan:
            self.scan()

    def switch_mode(self):
        self.restoring = not self.restoring
        self.setup()

    def choose_archive(self):
        if getattr(sys, "frozen", False):
            root = Path(os.environ["LOCALAPPDATA"]) / "SolioBridge"
        else:
            root = bundle.workspace() / "dev/local-backups"
        picked = filedialog.askdirectory(
            title="Select this bridge’s latest installation folder",
            initialdir=root if root.is_dir() else Path.home(),
            mustexist=True,
        )
        if picked:
            self.archive = Path(picked)
            self.hint.config(text=picked, fg=ACCENT)
            self.enable()

    def recovery_help(self):
        from tkinter import messagebox

        messagebox.showinfo(
            "SONOFF recovery",
            (
                "Use the folder created by the latest install attempt on this unit. For a manual installation, select the personalized archive with first.img, second.img, release and transport. Never use another unit’s files.\n\n"
                "Recovery needs no WSL or Internet. Leave at least 362 MiB free in the backup location. Keep the entire folder private, including every p8 snapshot.\n\n"
                "A confirmed restore replaces the installed system and current data with your original SONOFF backup. It cannot undo changes on the separate Zigbee coordinator."
            ),
            parent=self.window,
        )

    def wiring(self):
        open_local(RESOURCES / "docs/hardware/unshielded-pins.png")

    def help(self):
        from tkinter import messagebox

        messagebox.showinfo(
            "Before installing",
            (
                "• Stock SONOFF Bridge-MT V1.1, firmware 1.1.0, SDK 197.\n"
                "• 3.3 V logic in both directions. Use a level shifter if needed.\n"
                "• Stable USB-C power and trusted Ethernet with DHCP.\n"
                "• 3 GiB free disk space. Keep each bridge’s backups private.\n"
                "• x86-64 Ubuntu 24.04 or compatible Linux. On Windows, install Ubuntu in WSL and finish its first launch.\n\n"
                "In Ubuntu, install any missing tools with\n"
                "sudo apt update && sudo apt install squashfs-tools python3 openssl dpkg diffutils ca-certificates\n\n"
                "The installer downloads verified build packages on first use. Stay near the bridge for one button tap during testing."
            ),
            parent=self.window,
        )

    def scan(self):
        if self.scanning:
            return
        self.scanning = True
        self.refresh.config(state="disabled")
        self.switch.config(state="disabled")
        self.enable()
        self.hint.config(text="Checking available adapters and build hosts…", fg=MUTED)

        def detect():
            try:
                ports = trial.adapters()
            except (ImportError, OSError):
                ports = []
            self.events.put((ports, [] if self.restoring else build.builder_options()))

        threading.Thread(target=detect, daemon=True).start()

    def detected(self, ports, builders):
        self.scanning = False
        self.refresh.config(state="normal")
        self.switch.config(state="normal")
        for field, names in ((self.ports, ports), (self.builders, builders)):
            field.config(values=names)
            if field.get() not in names:
                field.set(names[0] if len(names) == 1 else "")
        if not ports:
            hint = "Connect a CH340 (1A86:7523) to this PC and refresh. Leave bridge power off."
        elif self.restoring:
            hint = (
                str(self.archive)
                if self.archive
                else "Choose the latest installation folder for this bridge."
            )
        elif not builders:
            hint = "No Linux builder found. See Requirements, finish WSL setup and refresh."
        else:
            hint = "Keep 3 GiB free for backups. The RAM test will ask for a button tap."
        self.hint.config(text=hint, fg=ACCENT if ports and (builders or self.restoring) else ALERT)
        self.enable()

    def enable(self):
        selected = self.archive if self.restoring else self.ready.get() and self.builder.get()
        ok = not self.scanning and self.port.get() and selected
        self.go.config(state="normal" if ok else "disabled")
        return bool(ok)

    def start(self):
        if self.job or not self.enable():
            return
        self.job = (
            Restore(self.port.get(), self.archive, self.events.put)
            if self.restoring
            else Install(self.port.get(), self.builder.get(), self.events.put)
        )
        self.reset()
        self.started = time.monotonic()
        body = self.body
        self.step = label(body, "", 12, ACCENT, True)
        self.step.pack(anchor="w")
        self.title = label(body, "", 27, INK, True, wraplength=530)
        self.title.pack(anchor="w", pady=(15, 8))
        self.status = label(body, "", 16, MUTED, wraplength=520)
        self.status.pack(anchor="w")
        self.progress = ttk.Progressbar(body, mode="indeterminate")
        self.progress.pack(fill="x", pady=(28, 10))
        self.timer = label(body, "", 13, MUTED)
        self.timer.pack(anchor="w")
        actions = tk.Frame(body, bg=BG)
        actions.pack(side="bottom", fill="x")
        self.cancel = button(actions, "Cancel before flash", self.stop)
        self.cancel.pack(side="left")
        self.approve = button(actions, "Erase SolioBridge and restore SONOFF", self.confirm, True)
        self.approve.config(bg=ALERT, activebackground="#793016")
        self.note = label(body, "", 14, MUTED, wraplength=520)
        self.note.pack(side="bottom", anchor="w", pady=20)
        threading.Thread(target=self.worker).start()

    def worker(self):
        # Do not let Windows idle sleep interrupt an active disk operation.
        if sys.platform == "win32":
            import ctypes

            ctypes.windll.kernel32.SetThreadExecutionState(0x80000001)
        try:
            self.events.put(self.job.run())
        except Exception as exc:
            self.events.put(exc)
        finally:
            if sys.platform == "win32":
                ctypes.windll.kernel32.SetThreadExecutionState(0x80000000)

    def stop(self):
        if self.job.cancel():
            self.approve.pack_forget()
            self.cancel.config(state="disabled")
            self.note.config(
                text="Stopping after the current operation. Leave power connected until it finishes."
            )
        else:
            self.note.config(
                text="Writing or verifying the disk. Keep power connected and wait for completion.",
                fg=ALERT,
            )

    def confirm(self):
        if self.restoring and self.job.confirm():
            self.approve.pack_forget()
            self.cancel.config(state="disabled")

    def update(self, event):
        self.highlight(event.step)
        self.step.config(
            text=f"STEP {event.step + 1} OF {len(STEPS)}    /    "
            + ("ACTION NEEDED" if event.action else "IN PROGRESS"),
            fg=ALERT if event.action else ACCENT,
        )
        self.title.config(text=event.title)
        self.status.config(text=event.message)
        if event.action:
            self.window.bell()
            self.window.lift()
        self.progress.stop()
        if event.percent is None:
            self.progress.config(mode="indeterminate")
            self.progress.start(14)
        else:
            self.progress.config(mode="determinate", value=event.percent)
        if self.job.locked:
            self.approve.pack_forget()
            self.cancel.config(state="disabled")
            self.note.config(text="Do not unplug the bridge or close this application.", fg=ALERT)
        elif self.restoring and str(self.cancel["state"]) == "normal":
            if event.step == 5:
                self.approve.pack(side="right")
                self.note.config(
                    text=f"Current data saved in {self.job.snapshot.parent}\n\nConfirm within 10 minutes or cancel to keep SolioBridge.",
                    fg=ALERT,
                )
            else:
                self.note.config(
                    text="Read-only recovery check. Nothing will be erased without confirmation."
                )
        elif str(self.cancel["state"]) == "normal":
            self.note.config(
                text="The installer will only write after both backups, the RAM test and recovery checks pass."
            )

    def finish(self, result):
        job = self.job
        self.job = None
        self.reset()
        body = self.body
        action = tk.Frame(body, bg=BG)
        action.pack(side="bottom", fill="x")
        if isinstance(result, Restored):
            self.highlight(len(RESTORE_STEPS))
            label(body, "FULL DISK VERIFIED", 12, ACCENT, True).pack(anchor="w")
            label(body, "SONOFF restored", 28, INK, True).pack(anchor="w", pady=12)
            label(
                body,
                "All 480 MiB matched the original backup before reboot. The signed factory kernel started. Check the router for the current address and verify the SONOFF web console.",
                16,
                INK,
                wraplength=510,
            ).pack(anchor="w")
            label(
                body,
                "The Zigbee coordinator is separate. Keep the pre-restore snapshot in "
                + result.snapshot.parent.name
                + ".",
                15,
                MUTED,
                wraplength=510,
            ).pack(anchor="w", pady=18)
            button(action, "Done", self.close, True).pack(side="right")
        elif isinstance(result, Result):
            self.highlight(len(STEPS))
            label(body, "INSTALLATION VERIFIED", 12, ACCENT, True).pack(anchor="w")
            label(body, "Your bridge is ready", 28, INK, True).pack(anchor="w", pady=(8, 12))
            label(body, f"https://{result.address}/", 21, ACCENT, True).pack(anchor="w")
            label(body, "Zigbee2MQTT  ·  " + result.gateway, 15, MUTED).pack(anchor="w", pady=6)
            label(
                body,
                "Match this SHA-256 fingerprint with the browser certificate before you set a password.",
                14,
                INK,
                wraplength=510,
            ).pack(anchor="w", pady=(15, 5))
            fp = result.fingerprint
            label(body, fp[:48] + "\n" + fp[48:], 14, ACCENT, True).pack(anchor="w")
            label(
                body,
                "Select Start setup, tap the flashing bridge button and create your password. Save the private backup folder on separate storage.",
                15,
                INK,
                wraplength=520,
            ).pack(anchor="w", pady=20)
            button(
                action,
                "Open dashboard",
                lambda: webbrowser.open(f"https://{result.address}/"),
                True,
            ).pack(side="right")
        else:
            self.highlight(job.step)
            heading = (
                "Cancelled"
                if isinstance(result, Cancelled)
                else "Check startup"
                if job.verified
                else "Check recovery"
                if job.locked
                else "Stopped before writing"
            )
            label(
                body,
                (RESTORE_STEPS if self.restoring else STEPS)[job.step].upper(),
                12,
                ALERT,
                True,
            ).pack(anchor="w")
            label(body, heading, 28, INK, True).pack(anchor="w", pady=12)
            label(body, error_message(job, result), 16, INK, wraplength=520).pack(anchor="w")
            if job.locked:
                text = (
                    "The full disk matched after flashing. "
                    if job.verified
                    else "The disk state is uncertain. Keep USB-C connected. "
                )
                text += "Keep the archive and every data snapshot. Review the recovery guide before any further flash operation."
                button(action, "Recovery guide", self.recovery_help).pack(side="right")
            else:
                text = "No flash write started."
                if job.folder and self.restoring:
                    text += " Keep every snapshot. If an earlier write was interrupted, use the same archive to complete recovery."
                elif job.folder:
                    text += " Keep any captures private. Power-cycle to resume the existing system."
                button(action, "Back to setup", self.setup, True).pack(side="right")
            label(body, text, 15, MUTED, wraplength=520).pack(anchor="w", pady=18)
        if job.folder:
            label(body, "PRIVATE BACKUP FOLDER", 11, MUTED, True).pack(anchor="w", pady=(10, 3))
            label(body, str(job.folder), 13, MUTED, wraplength=520).pack(anchor="w")
            button(action, "Open backups", lambda: open_local(job.folder)).pack(side="left")

    def close(self):
        if self.job:
            self.stop()
        else:
            self.window.destroy()

    def drain(self):
        while not self.events.empty():
            item = self.events.get_nowait()
            if isinstance(item, tuple):
                self.detected(*item)
            elif isinstance(item, Progress):
                self.update(item)
            else:
                self.finish(item)
        if self.started:
            elapsed = int(time.monotonic() - self.started)
            self.timer.config(text=f"Elapsed  {elapsed // 60:02}:{elapsed % 60:02}")
        self.window.after(100, self.drain)


def main():
    if sys.argv[1:] == ["--check"]:
        # Exercise both packaged views without enumerating or opening serial ports.
        window = tk.Tk()
        window.withdraw()
        app = App(window, scan=False)
        app.restoring = True
        app.setup(scan=False)
        window.update_idletasks()
        window.destroy()
        builders = build.builder_options()
        if not builders:
            raise SystemExit(2)
        preflight(bundle.workspace(), builders[0])
        return
    if sys.argv[1:]:
        raise SystemExit("Open the installer without arguments, or use --check.")
    window = tk.Tk()
    App(window)
    window.mainloop()


if __name__ == "__main__":
    main()
