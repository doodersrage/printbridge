"""Planned pauses, upload retries, time estimates, the print queue and the update check."""

import re
import time

import httpx
import pytest
from conftest import set_printer, wait_for

from printbridge import config, estimate, history, pause, updates
from printbridge.config import PrinterConfig
from printbridge.gcode import GcodeStats
from printbridge.jobs import JobStore
from printbridge.printers import (
    CrealityBox,
    OctoPrint,
    PrinterError,
    PrinterStatus,
    PrinterUnreachable,
)
from printbridge.slicer import SliceOptions


@pytest.fixture
def store(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "DATA_DIR", tmp_path)
    return JobStore(tmp_path / "jobs")


# ---- pauses ---------------------------------------------------------------


def layered(path, layers=5, height=0.2, absolute=False):
    lines = ["G90", "M82" if absolute else "M83", "G1 X1 Y20 Z0.28 F5000", "G1 X1 Y145 E15"]
    for i in range(1, layers + 1):
        z = round(i * height, 3)
        lines += [";LAYER_CHANGE", f";Z:{z}", f";HEIGHT:{height}", "G1 E-.8 F2400", f"G1 Z{z} F300",
                  f"G1 X{100 + i} Y100 F7500", "G1 E.8 F2400", "G1 F1200", f"G1 X{110 + i} Y{105.5 + i} E.5 ; wall"]
    path.write_text("\n".join([*lines, "G91", "G1 Z10", "M84 X Y E"]) + "\n")
    return path


def run(text):
    """Replay moves; returns the position and feed rate before each line, in order."""
    pos, out = {"X": 0.0, "Y": 0.0, "Z": 0.0, "F": 0.0}, []
    for line in text.splitlines():
        out.append((line, dict(pos)))
        if line.startswith("G1 "):
            for k, v in re.findall(r"([XYZF])(-?[\d.]+)", line.split(";")[0]):
                pos[k] = float(v)
    return out


def test_pause_is_between_layers_and_restores_the_state(tmp_path):
    g = layered(tmp_path / "a.gcode")
    before = g.read_text()
    assert pause.insert(g, [0.4], "M0") == []
    after = g.read_text()
    start, end = after.index(pause.MARKER), after.index(pause.MARKER + "_END")
    block = after[start:end]
    # Removing the block gives the original file, and it sits right before layer 3.
    assert after[:start] + after[end + len(pause.MARKER) + 5:] == before
    assert after[end:].splitlines()[1:3] == [";LAYER_CHANGE", ";Z:0.6"]
    replay = run(after)
    at = {line: pos for line, pos in replay if line.startswith(pause.MARKER)}
    assert len(at) == 2 and len({tuple(p.items()) for p in at.values()}) == 1  # same X, Y, Z and F
    assert next(iter(at.values())) == {"X": 112.0, "Y": 107.5, "Z": 0.4, "F": 1200.0}
    lines = block.splitlines()
    assert lines.index("M84 S0 ; keep the motors on while waiting") < lines.index("M0") < lines.index("M84 S120")
    parked = next(pos for line, pos in replay if line == "M0")
    assert parked["Z"] == 10.4 and (parked["X"], parked["Y"]) == pause.PARK
    assert sum(float(e) for e in re.findall(r"E(-?[\d.]+)", block)) == 0


def test_pause_heights_between_layers_and_out_of_range(tmp_path):
    g = layered(tmp_path / "a.gcode")
    # 0.5 and 0.55 fall in the same gap (one pause); 0.1 is below the first layer; 1.0 is the top.
    assert pause.insert(g, [0.5, 0.55, 0.1, 1.0], "M0") == [0.1, 1.0]
    assert g.read_text().count("\nM0\n") == 1


def test_pause_never_turns_klipper_motors_off(tmp_path):
    g = layered(tmp_path / "a.gcode", absolute=True)
    pause.insert(g, [0.2], pause.default_command("moonraker"), klipper=True)
    block = g.read_text().split(pause.MARKER)[1]
    assert "\nPAUSE\n" in block and "M84" not in block
    assert block.index("M83") < block.index("E-2") < block.index("M82")  # absolute E is restored


def test_pause_options_are_tidied_and_limited():
    assert SliceOptions(pause_at=[12, 3.00001, 3]).pause_at == [3, 12]
    for bad in ([0], [251], [float(i) for i in range(1, 12)]):
        with pytest.raises(ValueError):
            SliceOptions(pause_at=bad)


async def test_job_with_unreachable_pause_says_so(client):
    job = (await client.post("/api/jobs", files={"file": ("m.stl", b"x")}, data={"options": '{"pause_at": [40]}'})).json()
    job = await wait_for(client, job["id"], "ready")
    assert "No pause at 40 mm" in job["error"]


# ---- retries --------------------------------------------------------------


async def test_only_failures_before_the_print_starts_are_retryable(sample_gcode):
    def fail(exc):
        def handler(request):
            raise exc("boom", request=request)
        return httpx.MockTransport(handler)

    class FTP:
        def __init__(self, error=None):
            self.error = error

        def login(self):
            if self.error:
                raise self.error

        def cwd(self, d): ...
        def storbinary(self, cmd, fh, blocksize=0): ...
        def size(self, name): return sample_gcode.stat().st_size
        def quit(self): ...
        def close(self): ...

    octo = PrinterConfig(kind="octoprint", url="http://o")
    with pytest.raises(PrinterUnreachable):
        await OctoPrint(octo, fail(httpx.ConnectError)).upload(sample_gcode, "a.gcode", True)
    # The print may have started when the answer is lost, so this must not be repeated.
    for host in (OctoPrint(octo, fail(httpx.ReadTimeout)),
                 CrealityBox(PrinterConfig(url="b"), fail(httpx.ReadTimeout), lambda h: FTP())):
        with pytest.raises(PrinterError) as e:
            await host.upload(sample_gcode, "a.gcode", True)
        assert not isinstance(e.value, PrinterUnreachable)
    for err in (OSError(113, "No route to host"), EOFError()):
        with pytest.raises(PrinterUnreachable):
            await CrealityBox(PrinterConfig(url="b"), None, lambda h, err=err: FTP(err)).upload(sample_gcode, "a", True)


async def flaky(client, monkeypatch, fake_host, sample_gcode, failures, error=PrinterUnreachable):
    monkeypatch.setattr(client.rt, "SEND_RETRY_DELAYS", (0, 0, 0))
    attempts = []

    async def upload(path, name, start):
        attempts.append(name)
        if len(attempts) <= failures:
            raise error("no route to host")

    fake_host.upload = upload
    job = (await client.post("/api/jobs", files={"file": ("p.gcode", sample_gcode.read_bytes())})).json()
    return job["id"], attempts


async def test_send_retries_until_the_printer_is_back(client, monkeypatch, fake_host, sample_gcode):
    jid, attempts = await flaky(client, monkeypatch, fake_host, sample_gcode, 2)
    set_printer(client, monkeypatch)
    await client.post(f"/api/jobs/{jid}/send", json={"start": True})
    job = await wait_for(client, jid, "sent")
    assert len(attempts) == 3 and job["error"] is None and job["started_print"]


async def test_send_gives_up(client, monkeypatch, fake_host, sample_gcode):
    jid, attempts = await flaky(client, monkeypatch, fake_host, sample_gcode, 99)
    set_printer(client, monkeypatch)
    await client.post(f"/api/jobs/{jid}/send", json={"start": True})
    job = await wait_for(client, jid, "ready")
    assert len(attempts) == 4 and job["error"] == "Send failed: no route to host"


async def test_send_does_not_repeat_other_errors(client, monkeypatch, fake_host, sample_gcode):
    jid, attempts = await flaky(client, monkeypatch, fake_host, sample_gcode, 99, PrinterError)
    set_printer(client, monkeypatch)
    await client.post(f"/api/jobs/{jid}/send", json={"start": True})
    await wait_for(client, jid, "ready")
    assert len(attempts) == 1


async def test_send_waits_until_the_printer_state_is_known(client, monkeypatch, fake_host, sample_gcode):
    jid, attempts = await flaky(client, monkeypatch, fake_host, sample_gcode, 99)
    st = set_printer(client, monkeypatch)
    inner = fake_host.upload

    async def upload(*a):
        st.online = False
        await inner(*a)

    fake_host.upload = upload
    await client.post(f"/api/jobs/{jid}/send", json={"start": True})
    job = await wait_for(client, jid, "ready")
    assert len(attempts) == 1 and "offline" in job["error"]


async def test_send_retry_stops_if_another_print_started(client, monkeypatch, fake_host, sample_gcode):
    jid, attempts = await flaky(client, monkeypatch, fake_host, sample_gcode, 99)
    st = set_printer(client, monkeypatch)
    inner = fake_host.upload

    async def upload(*a):
        st.state, st.file = "Printing", "other.gcode"
        await inner(*a)

    fake_host.upload = upload
    await client.post(f"/api/jobs/{jid}/send", json={"start": True})
    job = await wait_for(client, jid, "ready")
    assert len(attempts) == 1 and "busy" in job["error"]


# ---- estimates ------------------------------------------------------------


def record(duration, estimated, **kw):
    history.append(history.PrintRecord(name="x", ended_at=time.time(), duration=duration, estimated=estimated,
                                       **{"result": "printed", **kw}))


def test_time_factor_uses_comparable_prints_only(store):
    record(1100, 1000)
    record(1200, 1000)
    assert estimate.time_factor(store) == estimate.TimeFactor(factor=1.0, samples=2)  # not enough yet
    record(5000, 1000)  # left paused for an hour
    record(200, 100)  # mostly heating
    record(1900, 1000, result="stopped")
    record(1900, 1000, paused=True)
    record(None, 1000)
    record(1300, 1000)
    assert estimate.time_factor(store) == estimate.TimeFactor(factor=1.2, samples=3)


def test_time_factor_learns_from_history_without_estimates(store):
    now = time.time()
    for resliced in (False, False, False, True):
        job = store.create("m.stl", None)
        store.update(job, stats=GcodeStats(print_seconds=1000), finished_at=None if resliced else now)
        history.append(history.PrintRecord(job_id=job.id, name="m", ended_at=now, duration=1100, result="printed"))
    assert estimate.time_factor(store) == estimate.TimeFactor(factor=1.1, samples=3)


def test_time_left(store):
    job = store.create("m.stl", None)
    store.update(job, stats=GcodeStats(print_seconds=1000))
    st = PrinterStatus(online=True, state="Printing", progress=25, remaining=700)
    assert estimate.time_left(st, job, estimate.TimeFactor(factor=1.2, samples=3)) == 900
    assert estimate.time_left(st, job, estimate.TimeFactor(samples=2)) == 700
    assert estimate.time_left(st, None, estimate.TimeFactor(factor=1.2, samples=3)) == 700
    assert estimate.finish_at(st, 900) == pytest.approx(time.time() + 900, abs=5)
    assert estimate.finish_at(st.model_copy(update={"state": "Paused"}), 900) is None


async def test_home_assistant_gets_the_corrected_time(store, monkeypatch):
    from printbridge import monitor

    for _ in range(3):
        record(1200, 1000)
    job = store.create("m.gcode", None)
    store.update(job, state="sent", sent_at=time.time(), stats=GcodeStats(print_seconds=1000))

    class Host:
        async def status(self):
            return PrinterStatus(online=True, state="Printing", file="m.gcode", progress=50, remaining=500)

    monkeypatch.setattr(monitor, "make_host", lambda cfg: Host())
    m = monitor.Monitor(lambda: config.Settings(printer=config.PrinterConfig(url="x")), store)
    seen = []

    async def listener(st, job):
        seen.append(st.remaining)

    m.listeners.append(listener)
    await m.poll()
    assert seen == [600]


# ---- queue ----------------------------------------------------------------


async def test_queue_order_and_removal_when_printed(client, monkeypatch, fake_host, sample_gcode):
    set_printer(client, monkeypatch)
    a, b, c = [(await client.post("/api/jobs", files={"file": (f"{n}.gcode", sample_gcode.read_bytes())})).json()["id"]
               for n in "abc"]
    assert (await client.put("/api/queue", json={"job_ids": [b, a, c, b]})).json() == [b, a, c]
    assert (await client.put("/api/queue", json={"job_ids": [c, b]})).json() == [c, b]
    assert (await client.put("/api/queue", json={"job_ids": ["nope"]})).status_code == 404
    assert fake_host.sent == []  # queueing never prints

    jobs = client.main.state.jobs
    await client.post(f"/api/jobs/{c}/send", json={"start": False})  # uploading is not printing
    await wait_for(client, c, "sent")
    assert [j.id for j in jobs.queue()] == [c, b]
    await client.post(f"/api/jobs/{c}/send", json={"start": True})
    await wait_for(client, c, "sent")
    assert [j.id for j in jobs.queue()] == [b]
    assert [j.id for j in JobStore(jobs.root).queue()] == [b]  # survives a restart
    await client.delete(f"/api/jobs/{b}")
    assert jobs.queue() == []


async def test_queue_refuses_jobs_that_are_not_sliced(client):
    bad = (await client.post("/api/jobs", files={"file": ("bad.stl", b"FAIL")})).json()
    await wait_for(client, bad["id"], "failed")
    assert (await client.put("/api/queue", json={"job_ids": [bad["id"]]})).status_code == 409


def test_prune_keeps_queued_jobs(store):
    job = store.create("m.stl", None)
    store.update(job, state="ready", created=time.time() - 40 * 86400)
    store.set_queue([job])
    assert store.prune(30) == []
    store.set_queue([])
    assert store.prune(30) == [job.id]


# ---- updates --------------------------------------------------------------


@pytest.mark.parametrize("tag, newer", [("v99.0.0", True), ("v0.0.1", False), ("nightly", False)])
async def test_update_check(tag, newer):
    seen = []
    t = httpx.MockTransport(lambda r: (seen.append(r), httpx.Response(200, json={"tag_name": tag}))[1])
    u = updates.UpdateChecker(lambda: True)
    await u.check(t)
    assert (u.info()["latest"] is not None) is newer
    assert seen[0].headers["User-Agent"] == "PrintBridge"
    if newer:
        assert u.info()["url"].endswith("/tag/v99.0.0")
        u.enabled = lambda: False
        assert u.info()["latest"] is None


async def test_version_endpoint(client):
    assert (await client.get("/api/version")).json()["latest"] is None


# ---- job messages and the print dialog ------------------------------------


async def test_error_is_dated_and_can_be_dismissed(client, sample_gcode):
    jid = (await client.post("/api/jobs", files={"file": ("p.gcode", sample_gcode.read_bytes())})).json()["id"]
    jobs = client.main.state.jobs
    jobs.update(jobs.get(jid), error="Send failed: no route to host")
    assert (await client.get(f"/api/jobs/{jid}")).json()["error_at"] == pytest.approx(time.time(), abs=5)
    assert (await client.delete(f"/api/jobs/{jid}/error")).status_code == 204
    job = (await client.get(f"/api/jobs/{jid}")).json()
    assert job["error"] is None and job["error_at"] is None and job["state"] == "ready"
    jobs.update(jobs.get(jid), state="failed", error="the reason it failed")
    assert (await client.delete(f"/api/jobs/{jid}/error")).status_code == 409


async def test_print_check(client, sample_gcode):
    from printbridge import spools

    jid = (await client.post("/api/jobs", files={"file": ("p.gcode", sample_gcode.read_bytes())})).json()["id"]
    assert (await client.get(f"/api/jobs/{jid}/print-check")).json() == {"problems": [], "spool": None}
    spools.upsert(spools.Spool(name="Black", remaining_g=2), make_loaded=True)
    r = (await client.get(f"/api/jobs/{jid}/print-check")).json()
    assert r["spool"] == {"name": "Black", "remaining_g": 2} and "2 g left" in r["problems"][0]
