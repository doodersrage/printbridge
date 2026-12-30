"""Pause a print at chosen heights, to drop in nuts or magnets or to swap filament.

The pause is written into the sliced G-code between two layers. The nozzle
retracts, lifts and parks away from the part, the print waits, and everything is
put back exactly as it was before the next layer starts.
"""

from __future__ import annotations

import re
from pathlib import Path

MARKER = ";PRINTBRIDGE_PAUSE"
LIFT = 10.0
MAX_Z = 250.0
PARK = (5.0, 200.0)  # left side, with the bed forward so the part is easy to reach
RETRACT = 2.0
EPS = 1e-3
# Marlin turns the motors off after a couple of idle minutes, which would lose the position.
MARLIN_IDLE_SECONDS = 120

_Z_RE = re.compile(r"^;Z:([\d.]+)")
_WORD_RE = re.compile(r"([XYZF])(-?\d*\.?\d+)")


def default_command(printer_kind: str) -> str:
    """M0 waits for the knob on the printer. OctoPrint turns it into its own pause; Klipper has PAUSE."""
    return "PAUSE" if printer_kind == "moonraker" else "M0"


def _block(pos: dict[str, float], absolute_e: bool, command: str, klipper: bool) -> list[str]:
    x, y, z, f = pos["X"], pos["Y"], pos["Z"], pos["F"]
    lines = [f"{MARKER} after {z:g} mm"]
    if absolute_e:
        lines.append("M83")
    lines += [
        f"G1 E-{RETRACT:g} F2400",
        f"G1 Z{min(z + LIFT, MAX_Z):g} F600",
        f"G1 X{PARK[0]:g} Y{PARK[1]:g} F6000",
        "M400",
    ]
    if not klipper:  # in Klipper M84 switches the motors off at once, whatever its arguments
        lines.append("M84 S0 ; keep the motors on while waiting")
    lines += [ln.strip() for ln in command.splitlines() if ln.strip()]
    if not klipper:
        lines.append(f"M84 S{MARLIN_IDLE_SECONDS}")
    lines += [
        "G90",
        f"G1 X{x:g} Y{y:g} F6000",
        f"G1 Z{z:g} F600",
        f"G1 E{RETRACT:g} F2400",
        f"G1 F{f:g}",
    ]
    if absolute_e:
        lines.append("M82")
    lines.append(f"{MARKER}_END")
    return [ln + "\n" for ln in lines]


def insert(gcode: Path, heights: list[float], command: str, klipper: bool = False) -> list[float]:
    """Pause once everything up to each height is printed. Returns heights that matched no layer change."""
    pending = sorted(heights)
    if not pending:
        return []
    skipped: list[float] = []
    pos = {"X": 0.0, "Y": 0.0, "Z": 0.0, "F": 3000.0}
    absolute_e = True
    layer_z: float | None = None
    held: list[str] = []  # ";LAYER_CHANGE", until the ";Z:" line after it is known
    tmp = gcode.with_suffix(".tmp")
    with gcode.open("r", errors="replace") as src, tmp.open("w") as out:
        for line in src:
            if line.startswith(";LAYER_CHANGE"):
                held = [line]
                continue
            if held:
                m = _Z_RE.match(line)
                if m:
                    new_z = float(m.group(1))
                    due = [h for h in pending if h < new_z - EPS]
                    pending = pending[len(due):]
                    if due and layer_z is None:
                        skipped += due  # below the first layer
                    elif due:
                        out.writelines(_block(pos, absolute_e, command, klipper))
                    layer_z = new_z
                out.writelines(held)
                held = []
            out.write(line)
            if line[:3] in ("G0 ", "G1 ", "G2 ", "G3 "):
                for key, value in _WORD_RE.findall(line.split(";", 1)[0]):
                    pos[key] = float(value)
            elif line.startswith("M82"):
                absolute_e = True
            elif line.startswith("M83"):
                absolute_e = False
        out.writelines(held)
    tmp.replace(gcode)
    return skipped + pending  # what is left is at or above the top of the model
