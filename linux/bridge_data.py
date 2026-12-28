"""Preserve a live Bridge-MT data volume and rehearse exact p8 recovery."""

import hashlib
from pathlib import Path
import struct
import sys
import tempfile

from bridge_backup import RUN, channel, receive, stage_file
from bridge_clone import LOGICAL, SECTOR, SIZE

START, LENGTH = (n * SECTOR for n in LOGICAL[-1])
EXTENT = 32768 * SECTOR
WRITER = Path(__file__).with_name("p8-write.sh")


def identity(path, offset=0):
    """Fingerprint the ext4 UUID, without mounting or replaying the stock journal."""
    with path.open("rb") as f:
        f.seek(offset + 1024)
        head = f.read(1024)
    if len(head) != 1024 or head[56:58] != b"\x53\xef":
        raise ValueError("Missing ext superblock on p8")
    blocks = struct.unpack_from("<I", head, 4)[0]
    log_block = struct.unpack_from("<I", head, 24)[0]
    features = struct.unpack_from("<I", head, 96)[0]
    uuid = head[104:120]
    if (blocks, log_block) != (304636, 0) or not features & 0x40 or not any(uuid):
        raise ValueError("Unexpected Bridge-MT ext4 geometry or identity")
    return hashlib.sha256(uuid).hexdigest()


def check_volume(board, expected):
    # Read the UUID directly. Do not mount or replay a journal to identify the unit.
    actual = board.shell("dd if=/dev/mmcblk0p8 bs=1 skip=1128 count=16 2>/dev/null | sha256sum")
    if actual.split()[:1] != [expected]:
        raise ValueError("This backup belongs to a different data volume")


def persistent(folder):
    marker = folder / "release/PERSISTENT"
    if not marker.exists():
        return False
    if marker.read_text(encoding="ascii").strip() != identity(
        folder / "first.img", START
    ):
        raise ValueError("Persistent archive is for another data volume")
    return True


def guard(board):
    stage_file(board, WRITER.read_bytes(), "/tmp/p8.sh")
    if "BRIDGE_P8_READY" not in board.shell("sh /tmp/p8.sh guard").splitlines():
        raise ValueError("Recovery must have both p6 and p8 idle")


def snapshot(board, ip, folder):
    """Keep the original archives and every pre-write data capture separate."""
    guard(board)
    dest = Path(tempfile.mkdtemp(prefix="p8-", dir=folder)) / "data.img"
    print("Saving the unmounted p8 before changes.", flush=True)
    receive(board, ip, dest, mode="data", size=LENGTH)
    with dest.open("rb") as f:
        digest = hashlib.file_digest(f, "sha256").hexdigest()
    board._verify("/dev/mmcblk0p8", digest)
    dest.with_name("SHA256SUMS").write_text(f"{digest}  data.img\n", encoding="ascii")
    print(f"Verified the current data archive in {dest.parent}", flush=True)
    return dest


def changes(stock, snapshot):
    """Read bounded blocks including the short, sector-aligned final extent."""
    if stock.stat().st_size != SIZE or snapshot.stat().st_size != LENGTH:
        raise ValueError("Unexpected stock or live data size")
    with stock.open("rb") as disk, snapshot.open("rb") as current:
        disk.seek(START)
        for offset in range(0, LENGTH, EXTENT):
            length = min(EXTENT, LENGTH - offset)
            was, want = current.read(length), disk.read(length)
            if len(was) != length or len(want) != length:
                raise ValueError("Short read during data restore")
            if was != want:
                yield offset // EXTENT, hashlib.sha256(was).hexdigest(), want


def recover(board, ip, folder, saved, *, write=False):
    """Run only after the outside-of-p6 check binds the snapshot to this board."""
    stock = folder / "first.img"
    # Check that all rollback sources still match before replacing an extent.
    with saved.open("rb") as f:
        digest = hashlib.file_digest(f, "sha256").hexdigest()
    if saved.with_name("SHA256SUMS").read_text().splitlines() != [
        f"{digest}  data.img"
    ]:
        raise ValueError("Data snapshot changed")
    with stock.open("rb") as disk:
        expected = hashlib.file_digest(disk, "sha256").hexdigest()
    if (folder / "SHA256SUMS").read_text().splitlines() != [
        f"{expected}  first.img",
        f"{expected}  second.img",
    ]:
        raise ValueError("Stock disk changed")
    guard(board)
    board._verify("/dev/mmcblk0p8", digest)
    board.shell(f"mv {RUN}/original {RUN}/p6.saved")
    mode = "restore" if write else "check"
    marker = "BRIDGE_P8_VERIFIED" if write else "BRIDGE_P8_CHECKED"
    count = 0
    for index, before, payload in changes(stock, saved):
        after = hashlib.sha256(payload).hexdigest()
        with channel(board, ip, "stage") as conn:
            conn.sendall(payload)
            conn.unwrap().close()
        result = board.shell(
            f"sh /tmp/p8.sh {mode} {index} {before} {after}", timeout=120
        )
        if marker not in result.splitlines():
            raise ValueError(f"Unverified p8 extent {index}")
        count += 1
        board.shell(f"rm {RUN}/original")
    board.shell(f"mv {RUN}/p6.saved {RUN}/original")
    print(f"p8 {mode} verified {count} changed extents.", flush=True)
    # The p6 writer must still match every byte outside its prefix to stock.
    return count


if __name__ == "__main__":
    print(identity(Path(sys.argv[1]), START))
