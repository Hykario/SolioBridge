use super::*;
use std::collections::VecDeque;

const VERSION: &str =
    "U-Boot 2021.10 (Sep 23 2026 - 03:13:58 +0000), Build: jenkins-Bridge-MT-SDK-197";

// Each reply is only available after the corresponding write. The small
// fragments force the console parser to handle split prompts and CRLF.
struct Replay {
    pending: VecDeque<u8>,
    exchanges: VecDeque<(String, String)>,
}

impl Wire for Replay {
    fn reset(&mut self) -> Result<()> {
        Ok(())
    }

    fn send(&mut self, data: &[u8]) -> Result<()> {
        let (expected, reply) = self.exchanges.pop_front().expect("unexpected write");
        assert_eq!(expected.as_bytes(), data);
        self.pending.extend(reply.bytes());
        Ok(())
    }

    fn read(&mut self, buf: &mut [u8]) -> Result<usize> {
        assert!(!self.pending.is_empty(), "unexpected read");
        let count = self.pending.len().min(13);
        for byte in &mut buf[..count] {
            *byte = self.pending.pop_front().unwrap();
        }
        Ok(count)
    }
}

impl Replay {
    fn board(self) -> Board {
        Board {
            wire: Box::new(self),
            activity: Reporter::default(),
        }
    }
}

fn startup(part: u8) -> Replay {
    let args = format!(
        "console=ttyS0,115200n8 root=/dev/mmcblk0p{part} rootwait rootfstype=squashfs ro \
         init=/bin/sh LX_MEM=0x1000000000,0x1FB00000 cma=2M mtdparts= devtmpfs.mount=1"
    );
    let print = |args: &str| {
        let cmd = "printenv bootargs bootcmd\r";
        (
            cmd.into(),
            format!("{cmd}\nbootargs={args}\r\nbootcmd={BOOTCMD}\r\nSigmaStar # "),
        )
    };
    Replay {
        pending: format!("{VERSION}\r\nIn:    serial").into_bytes().into(),
        exchanges: [
            (
                " ".to_owned(),
                "\r\nHit any key: 0\r\nSigmaStar # ".to_owned(),
            ),
            print(BOOTARGS),
            (
                format!("setenv bootargs {args}\r"),
                format!("setenv bootargs {args}\r\nSigmaStar # "),
            ),
            print(&args),
            (
                "run bootcmd\r".into(),
                format!(
                    "{AUTHENTICATED}\r\nStarting kernel ...\r\nKernel command line: {args}\r\n\
                 VFS: Mounted root (squashfs filesystem) readonly on device 179:{part}.\r\n\
                 devtmpfs: mounted\r\nRun /bin/sh as init process\r\n/ # "
                ),
            ),
        ]
        .into(),
    }
}

#[test]
fn temporary_p6_and_p7_require_matching_boot_chain() {
    for part in [6, 7] {
        startup(part).board().boot(part == 7, &|| false).unwrap();
        let mut wrong = startup(part);
        wrong.exchanges[4].1 = wrong.exchanges[4].1.replace(AUTHENTICATED, "failed");
        assert!(wrong.board().boot(part == 7, &|| false).is_err());
        let mut wrong = startup(part);
        wrong.exchanges[4].1 = wrong.exchanges[4]
            .1
            .replace("readonly on device 179:", "unexpected ");
        assert!(wrong.board().boot(part == 7, &|| false).is_err());
    }
}

#[test]
fn boot_feedback_waits_for_a_valid_banner_and_requires_authentication_for_success() {
    use crate::{activity::Kind, job::Event};
    use std::sync::mpsc;

    for (banner, authenticated) in [(false, false), (true, false), (true, true)] {
        let mut replay = startup(7);
        if !banner {
            replay.pending[0] = b'?';
        }
        if !authenticated {
            replay.exchanges[4].1 = replay.exchanges[4].1.replace(AUTHENTICATED, "failed");
        }
        let (tx, rx) = mpsc::channel();
        let mut board = replay.board();
        board.activity = Reporter::new(tx);
        assert_eq!(board.boot(true, &|| false).is_ok(), authenticated);
        let mut kinds = Vec::new();
        for event in rx.try_iter() {
            let Event::Detail(update) = event else {
                panic!("Unexpected board event")
            };
            assert!(!update.label.contains(VERSION));
            kinds.push(update.kind);
        }
        assert_eq!(kinds.first(), Some(&Kind::Waiting));
        assert_eq!(kinds.contains(&Kind::Doing), banner);
        assert_eq!(kinds.contains(&Kind::Done), authenticated);
    }
}

#[test]
fn later_bridge_sdk_still_requires_the_exact_board_and_boot_protocol() {
    let newer = VERSION.replace("Sep 23", "Dec  2").replace("197", "209");
    for (line, ok) in [
        (newer.clone(), true),
        (newer.replace("Bridge-MT", "Other"), false),
        (format!("{newer}-suffix"), false),
    ] {
        let mut replay = startup(6);
        replay.pending = format!("{line}\r\nIn:    serial").into_bytes().into();
        if !ok {
            replay.exchanges.clear();
        }
        assert_eq!(replay.board().boot(false, &|| false).is_ok(), ok);
    }
}

#[test]
fn unexpected_versions_or_environment_stop_before_boot() {
    for i in [1, 3] {
        let mut scripted = startup(7);
        scripted.exchanges[i].1 = scripted.exchanges[i].1.replace(BOOTCMD, "changed");
        scripted.exchanges.truncate(i + 1);
        assert!(scripted.board().boot(true, &|| false).is_err());
    }
    let mut scripted = startup(6);
    scripted.exchanges.clear();
    scripted.pending[0] = b'?';
    assert!(scripted.board().boot(false, &|| false).is_err());
    let mut scripted = startup(6);
    scripted.exchanges.clear();
    assert!(scripted.board().boot(false, &|| true).is_err());
}

#[test]
fn command_framing_keeps_wrapped_echoes_and_secrets_out_of_errors() {
    let line = "echo ".to_owned() + &"x".repeat(155);
    let cmd = format!("echo BMT''BEGIN;{line};printf '\\nBMTEND=%d\\n' $?\r");
    let response = |status| {
        format!(
            "{}\r\n{}\r\nBMTBEGIN\r\nprivate\r\n\r\nBMTEND={status}\r\n/ # ",
            &cmd[..77],
            &cmd[77..]
        )
    };
    let mut board = Replay {
        pending: VecDeque::new(),
        exchanges: [(cmd.clone(), response(0)), (cmd.clone(), response(7))].into(),
    }
    .board();
    assert_eq!(board.shell(&line, 1).unwrap(), "private");
    let err = board.shell(&line, 1).unwrap_err();
    assert!(!format!("{err:?}").contains("private"));
    assert!(board.shell("echo one\recho two", 1).is_err());
    assert!(board.stage_file(b"anything", "/dev/mmcblk0").is_err());
    assert!(board.lease_factory("00:00:00:00:00:00").is_err());
}

#[test]
fn factory_restart_must_authenticate() {
    for (marker, valid) in [(AUTHENTICATED, true), ("failed", false)] {
        let mut board = Replay {
            pending: VecDeque::new(),
            exchanges: [(
                "reboot -f\r".into(),
                format!("{marker}\r\nStarting kernel ..."),
            )]
            .into(),
        }
        .board();
        assert_eq!(board.restart(None).is_ok(), valid);
    }
}

#[test]
fn verify_quiet_boot_even_if_the_first_uart_frame_was_interrupted() {
    let frame = |line: &str, body: &str| {
        let cmd = format!("echo BMT''BEGIN;{line};printf '\\nBMTEND=%d\\n' $?\r");
        (cmd.clone(), format!("{cmd}\n{body}\n/ # "))
    };
    for (first, verify, success) in [
        ("BMTBEGIN\n\nBMTEND=0", "CHECKED\n\nBMTEND=0", true),
        (
            "BMT[late message]BEGIN\n\nBMTEND=0",
            "CHECKED\n\nBMTEND=0",
            true,
        ),
        ("BMT[late message]BEGIN\n\nBMTEND=0", "\nBMTEND=1", false),
        ("BMTBEGIN\n\nBMTEND=0", "\nBMTEND=0", false),
    ] {
        let mut board = Replay {
            pending: VecDeque::new(),
            exchanges: [
                frame("mount -t proc proc /proc && dmesg -n 3", first),
                frame(QUIET_CHECK, &format!("BMTBEGIN\n{verify}")),
            ]
            .into(),
        }
        .board();
        assert_eq!(board.quiet_console().is_ok(), success);
    }
}
