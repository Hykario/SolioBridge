"""Use the same Linux modules for direct scripts and unittest discovery."""

from pathlib import Path
import sys

LINUX = Path(__file__).resolve().parents[1] / "linux"
sys.path.insert(0, str(LINUX))
