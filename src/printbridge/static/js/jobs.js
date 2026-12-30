"use strict";
// Job list: rendering, actions, plates, calibration results, thumbnails and combining.
// Classic scripts (not modules): they share top-level names and load in order.

/* ---------- jobs ---------- */

let jobsCache = [];
let jobsSnapshot = "";

/* the slicer's estimate, corrected by how long earlier prints really took */
function realSeconds(st) {
  if (!st?.print_seconds) return null;
  return st.print_seconds * (st.print_seconds >= 600 ? printer.time_factor?.factor ?? 1 : 1);
}

const thumbUrl = (job) => `/api/jobs/${job.id}/thumbnail.png?v=${job.stats?.print_seconds ?? ""}${job.options?.scale ?? ""}`;
const profileName = (kind, id) => profilesInfo?.[kind][id]?.split(" —")[0] ?? id;

/* one line to choose by: what it costs, how big it is, and anything unusual about it */
function jobSummary(job) {
  const parts = [];
  const st = job.stats;
  const o = job.options;
  const sec = realSeconds(st);
  if (sec) parts.push(fmtTime(sec));
  if (st?.filament_g) parts.push(`${st.filament_g.toFixed(1)} g`);
  else if (st?.filament_mm) parts.push(`${(st.filament_mm / 1000).toFixed(2)} m`);
  if (job.size) parts.push(fmtDims(job.size));
  if (o) {
    if (o.scale !== 100) parts.push(`${o.scale}%`);
    if (o.copies > 1) parts.push(`×${o.copies}`);
    if (o.pause_at?.length) parts.push(`⏸ at ${o.pause_at.join(", ")} mm`);
  }
  if (job.state === "printed" && job.finished_at) parts.push(`printed ${fmtDay(job.finished_at)}`);
  else if (job.state === "sent") parts.push(job.started_print ? "print started" : "uploaded to printer");
  return parts.join(" · ") || `added ${fmtDay(job.created)}`;
}

function jobDetails(job) {
  const when = (t) => new Date(t * 1000).toLocaleString();
  const o = job.options;
  const st = job.stats;
  const facts = [["Added", when(job.created)]];
  if (job.finished_at) facts.push([job.state === "stopped" ? "Stopped" : "Printed", when(job.finished_at)]);
  if (o) {
    facts.push(["Quality", profileName("qualities", o.quality)], ["Material", profileName("materials", o.material)],
      ["Infill", `${o.infill}%`]);
    if (o.supports !== "none") facts.push(["Supports", o.supports === "buildplate" ? "touching build plate" : "everywhere"]);
    if (o.brim) facts.push(["Brim", `${o.brim} mm`]);
    if (o.rotate) facts.push(["Rotated", `${o.rotate}°`]);
    if (o.nozzle_temp != null) facts.push(["Nozzle", `${o.nozzle_temp} °C`]);
    if (o.bed_temp != null) facts.push(["Bed", `${o.bed_temp} °C`]);
  }
  if (st?.print_time) facts.push(["Slicer's estimate", st.print_time]);
  if (st?.layers) facts.push(["Layers", st.layers]);
  if (st?.cost) facts.push(["Cost", st.cost.toFixed(2)]);
  return facts;
}

function printTitle() {
  if (!printer.online) return "Printer is offline";
  if (isPrinting()) return "Printer is busy — wait for the current print to finish";
  return "Send to the printer and start printing";
}

function updatePrintButtons() {
  const blocked = !printer.online || isPrinting();
  $$('#jobs [data-act="print"]').forEach((b) => {
    const job = jobsCache.find((j) => j.id === b.closest(".job").dataset.id);
    b.disabled = blocked || !job || !HAS_GCODE.includes(job.state) || job.state === "printing";
    b.title = printTitle();
  });
  const next = queuedJobs()[0];
  const btn = $("#queue-next");
  btn.disabled = blocked || !next || !SENDABLE.includes(next.state);
  btn.title = printTitle();
}

const selected = new Set();

/* ---------- finding jobs: search, filter and versions of the same model ---------- */

const openDetails = new Set(); // job ids
const openGroups = new Set(); // base names
let jobFilter = "all";
const FILTERS = {
  all: () => true,
  ready: (j) => j.state === "ready" || (j.state === "sent" && !j.started_print),
  printed: (j) => j.state === "printed",
};
const TOOLBAR_FROM = 5; // fewer jobs than this need no search

/* "case_plate" and "case_plate_1" are versions of the same model */
const baseName = (name) => name.replace(/[_-]v?\d{1,2}$/i, "").toLowerCase();

/* What to show, in order: jobs, and one entry per group of older versions. */
function arrangeJobs(jobs) {
  const tools = jobs.length >= TOOLBAR_FROM;
  const query = tools ? $("#job-search").value.trim().toLowerCase() : "";
  const shown = jobs.filter((j) => !tools || (FILTERS[jobFilter](j) && j.name.toLowerCase().includes(query)));
  if (!tools || query) return shown.map((job) => ({ job }));
  const groups = new Map();
  for (const j of shown) {
    const key = baseName(j.name);
    if (groups.has(key)) groups.get(key).push(j); else groups.set(key, [j]);
  }
  const out = [];
  for (const [key, [newest, ...rest]] of groups) {
    out.push({ job: newest });
    // Never tuck away something that is happening, waiting or needs attention.
    const quiet = (j) => SENDABLE.includes(j.state) && j.queue_pos == null && !j.error && !selected.has(j.id);
    out.push(...rest.filter((j) => !quiet(j)).map((job) => ({ job, older: true })));
    const older = rest.filter(quiet);
    if (!older.length) continue;
    out.push({ group: key, count: older.length });
    if (openGroups.has(key)) out.push(...older.map((job) => ({ job, older: true })));
  }
  return out;
}

function redrawJobs() {
  jobsSnapshot = "";
  renderJobs(jobsCache);
}

function groupRow({ group, count }) {
  const li = Object.assign(document.createElement("li"), { className: "job-group" });
  const open = openGroups.has(group);
  const b = Object.assign(document.createElement("button"), {
    type: "button", className: "ghost small-btn", textContent: `${open ? "▾ Hide" : "▸ Show"} ${count} older version${count > 1 ? "s" : ""}`,
  });
  b.dataset.group = group;
  b.setAttribute("aria-expanded", String(open));
  b.addEventListener("click", () => {
    if (open) openGroups.delete(group); else openGroups.add(group);
    redrawJobs();
  });
  li.append(b);
  return li;
}

$("#job-search").addEventListener("input", redrawJobs);
$("#job-filters").addEventListener("click", (e) => {
  const b = e.target.closest("[data-filter]");
  if (!b) return;
  jobFilter = b.dataset.filter;
  redrawJobs();
});

/* ---------- print queue ---------- */

const SENDABLE = ["ready", "sent", "printed", "stopped"];
const queuedJobs = () => jobsCache.filter((j) => j.queue_pos != null).sort((a, b) => a.queue_pos - b.queue_pos);

async function setQueue(ids) {
  try { await api("/api/queue", { method: "PUT", json: { job_ids: ids } }); } catch (e) { toast(e.message); }
  jobsSnapshot = "";
  refreshJobs();
}

function renderQueue() {
  const queue = queuedJobs();
  const ids = queue.map((j) => j.id);
  $("#queue").hidden = !queue.length;
  $("#queue-list").replaceChildren(...queue.map((job, i) => {
    const li = document.createElement("li");
    const row = document.createElement("div");
    const time = job.stats?.print_seconds ? ` · ${fmtTime(realSeconds(job.stats))}` : "";
    const state = SENDABLE.includes(job.state) ? "" : ` · ${job.state}`;
    const btn = (label, name, fn) => {
      const b = Object.assign(document.createElement("button"), { type: "button", className: "ghost small-btn", textContent: label, title: name });
      b.setAttribute("aria-label", `${name}: ${job.name}`);
      b.addEventListener("click", fn);
      return b;
    };
    row.append(Object.assign(document.createElement("span"), { textContent: `${job.name}${time}${state}` }));
    if (i) row.append(btn("↑", "Move up", () => { ids.splice(i - 1, 2, ids[i], ids[i - 1]); setQueue(ids); }));
    row.append(btn("✕", "Remove from the queue", () => setQueue(ids.filter((id) => id !== job.id))));
    li.append(row);
    return li;
  }));
}

$("#queue-next").addEventListener("click", async () => {
  const job = queuedJobs()[0];
  if (!job) return;
  try { await startPrint(job); } catch (e) { toast(e.message); }
  jobsSnapshot = "";
  refreshJobs();
});

/* options for slicing again from the form, keeping planned pauses at the same place in the model */
function resliceOptions(job) {
  const o = readOptions();
  return { ...o, original_size: job.options.original_size, pause_at: scalePauses(job.options.pause_at, o.scale / job.options.scale) };
}
function scalePauses(heights, factor) {
  return (heights ?? []).map((h) => Math.round(h * factor * 1000) / 1000).filter((h) => h > 0 && h <= 250);
}

function renderJobs(jobs) {
  const snap = JSON.stringify(jobs);
  // Don't rebuild the list while someone is using a select inside it.
  const focus = document.activeElement?.classList;
  if (snap === jobsSnapshot || focus?.contains("job-plate") || focus?.contains("cal-pick")) return;
  jobsSnapshot = snap;
  jobsCache = jobs;
  const list = $("#jobs");
  // Rebuilding the list would drop keyboard focus, so remember where it was.
  const at = list.contains(document.activeElement) ? document.activeElement : null;
  const back = at?.dataset.group != null ? `[data-group="${CSS.escape(at.dataset.group)}"]`
    : at?.dataset.act ? `.job[data-id="${at.closest(".job").dataset.id}"] [data-act="${at.dataset.act}"]` : null;
  list.replaceChildren();
  const rows = arrangeJobs(jobs);
  $("#job-tools").hidden = jobs.length < TOOLBAR_FROM;
  $$("#job-filters button").forEach((b) => {
    b.setAttribute("aria-pressed", String(b.dataset.filter === jobFilter));
    $("span", b).textContent = jobs.filter(FILTERS[b.dataset.filter]).length;
  });
  $("#jobs-empty").hidden = rows.length > 0;
  $("#jobs-empty").textContent = jobs.length ? "No jobs match." : "No jobs yet. Upload a model to get started.";
  const tpl = $("#job-tpl");
  for (const entry of rows) {
    if (entry.group) {
      list.append(groupRow(entry));
      continue;
    }
    const { job } = entry;
    const li = tpl.content.firstElementChild.cloneNode(true);
    li.classList.toggle("older", !!entry.older);
    li.dataset.id = job.id;
    $(".job-name", li).textContent = job.name;
    const pill = $(".job-state", li);
    pill.textContent = job.state;
    pill.classList.add(STATE_CLASS[job.state] || "x");
    $(".job-meta", li).textContent = jobSummary(job);
    fillFacts($(".job-facts", li), jobDetails(job));
    const details = $(".job-details", li);
    details.open = openDetails.has(job.id);
    details.addEventListener("toggle", () => { if (details.open) openDetails.add(job.id); else openDetails.delete(job.id); });
    if (job.error) {
      $(".job-error", li).hidden = false;
      $(".error-text", li).textContent = job.error;
      $(".error-time", li).textContent = job.error_at && job.state !== "sending" ? `${fmtDay(job.error_at)}, ${fmtClock(job.error_at * 1000)}` : "";
      $('[data-act="dismiss"]', li).hidden = !SENDABLE.includes(job.state);
    }

    const info = job.source_info;
    if (info?.warnings?.length && job.options) {
      const warn = $(".job-warn", li);
      warn.hidden = false;
      const usingOriginal = job.options.original_size && info.scale;
      $(".warn-text", warn).textContent = usingOriginal
        ? `${info.warnings.filter((w) => !w.startsWith("This file scales")).join(" ")} Printing at the model's original size (the file's ${Math.round(info.scale * 100)}% scale is ignored).`.trim()
        : `⚠ ${info.warnings.join(" ")}`;
      const btn = $('[data-act="orig-size"]', warn);
      if (info.scale && IDLE.includes(job.state)) {
        btn.hidden = false;
        btn.textContent = usingOriginal ? `Use the file's ${Math.round(info.scale * 100)}%` : "Use original size";
      }
    }

    const sel = $(".job-select", li);
    const combinable = !!job.options && IDLE.includes(job.state) && !job.calibration;
    sel.disabled = !combinable;
    sel.checked = combinable && selected.has(job.id);
    if (!combinable) selected.delete(job.id);

    const img = $(".thumb img", li);
    if (job.thumbnail) {
      img.src = thumbUrl(job);
      img.hidden = false;
    }

    const cal = job.calibration;
    if (cal && cal.bands.length && HAS_GCODE.includes(job.state)) {
      const box = $(".cal-result", li);
      box.hidden = false;
      const unit = cal.kind === "temperature" ? " °C" : " mm";
      $(".cal-bands", li).textContent = `Bands from the bottom, ${cal.bands[1].z_from - cal.bands[0].z_from} mm each: `
        + cal.bands.map((b) => `${b.value}${unit}`).join(" → ");
      const pick = $(".cal-pick", li);
      cal.bands.forEach((b, i) => pick.append(new Option(`${i + 1}: ${b.value}${unit} (${b.z_from}–${b.z_to} mm)`, b.value)));
    } else if (cal && cal.kind === "dimension" && HAS_GCODE.includes(job.state)) {
      const box = $(".cal-result", li);
      box.hidden = false;
      box.replaceChildren(Object.assign(document.createElement("span"), {
        className: "muted",
        textContent: "Should measure 20.0 mm on every side (the bump is extra, on the X side). Within ±0.2 mm is normal for this printer.",
      }));
    } else if (cal && cal.kind === "first_layer" && HAS_GCODE.includes(job.state)) {
      const box = $(".cal-result", li);
      box.hidden = false;
      box.replaceChildren(Object.assign(document.createElement("span"), {
        className: "muted",
        textContent: "While it prints, use Live Z on the Printer card until the squares are smooth with no gaps between lines, then enter that offset on the printer's screen to keep it.",
      }));
    }

    if (job.plates?.length) {
      const pick = $(".plate-pick", li);
      pick.hidden = false;
      const sel = $(".job-plate", li);
      for (const p of job.plates) {
        const objs = p.objects.length ? ` (${p.objects.slice(0, 3).join(", ")}${p.objects.length > 3 ? "…" : ""})` : "";
        sel.append(new Option(`${p.id}${p.name ? ` · ${p.name}` : ""}${objs}`, p.id));
      }
      sel.value = job.options?.plate ?? job.plates[0].id;
      sel.disabled = !IDLE.includes(job.state);
    }

    const hasGcode = HAS_GCODE.includes(job.state);
    const queueBtn = $('[data-act="queue"]', li);
    queueBtn.textContent = job.queue_pos != null ? "Unqueue" : "Queue";
    queueBtn.title = job.queue_pos != null ? "Take it out of the print queue" : "Print it later, after the jobs already in the queue";
    queueBtn.disabled = job.queue_pos == null && !SENDABLE.includes(job.state);
    if (!job.options && !hasGcode) $('[data-act="view"]', li).remove();
    list.append(li);
  }
  if (back) $(back, list)?.focus();
  renderQueue();
  updatePrintButtons();
  syncCombine();
  queueThumbnails(jobs);
}

function syncCombine() {
  const n = selected.size;
  const btn = $("#combine-btn");
  btn.disabled = n < 2;
  btn.textContent = n >= 2 ? `Combine ${n} selected` : "Combine selected";
}

/* thumbnails are rendered in the browser from each job's 3D preview */
const thumbQueue = new Set();
let thumbBusy = false;
function queueThumbnails(jobs) {
  for (const j of jobs) {
    if (j.options && !j.thumbnail && HAS_GCODE.includes(j.state)) thumbQueue.add(j.id);
  }
  drainThumbnails();
}
async function drainThumbnails() {
  if (thumbBusy || !window.PrintBridgeViewer?.thumbnail) return;
  const id = thumbQueue.values().next().value;
  if (!id) return;
  thumbQueue.delete(id);
  thumbBusy = true;
  try {
    const job = jobsCache.find((j) => j.id === id);
    if (job && !job.thumbnail) {
      const blob = await window.PrintBridgeViewer.thumbnail(job);
      if (blob) {
        await fetch(`/api/jobs/${id}/thumbnail`, { method: "PUT", body: blob, headers: { "Content-Type": "image/png" } });
        jobsSnapshot = "";
      }
    }
  } catch { /* a missing thumbnail is not worth bothering anyone about */ }
  thumbBusy = false;
  if (thumbQueue.size) setTimeout(drainThumbnails, 200);
  else refreshJobs();
}
window.addEventListener("printbridge-viewer-ready", () => queueThumbnails(jobsCache));
window.addEventListener("printbridge-jobs-changed", () => { jobsSnapshot = ""; refreshJobs(); });

$("#combine-btn").addEventListener("click", async () => {
  const ids = [...selected];
  const name = await ask({ title: `Combine ${ids.length} models`, message: "Name for the combined plate:", ok: "Combine", input: "combined" });
  if (!name?.trim()) return;
  try {
    await api("/api/jobs/combine", { method: "POST", json: { job_ids: ids, name: name.trim(), options: readOptions() } });
    selected.clear();
  } catch (e) { toast(e.message); }
  jobsSnapshot = "";
  refreshJobs();
});

async function refreshJobs() {
  let jobs;
  try { jobs = await api("/api/jobs"); } catch { return; /* keep the last list on transient errors */ }
  try {
    renderJobs(jobs);
  } catch (e) {
    // Never leave an empty card that looks as if the jobs were lost.
    console.error(e);
    $("#jobs-empty").hidden = false;
    $("#jobs-empty").textContent = `Your jobs are safe, but the list could not be shown (${e.message}). Try reloading the page with Ctrl+Shift+R.`;
  }
}

$("#jobs").addEventListener("change", async (ev) => {
  if (ev.target.classList.contains("job-select")) {
    const id = ev.target.closest(".job").dataset.id;
    if (ev.target.checked) selected.add(id); else selected.delete(id);
    syncCombine();
    return;
  }
  if (!ev.target.classList.contains("job-plate")) return;
  const job = jobsCache.find((j) => j.id === ev.target.closest(".job").dataset.id);
  ev.target.blur();
  try {
    await api(`/api/jobs/${job.id}/reslice`, { method: "POST", json: { ...job.options, plate: Number(ev.target.value), pause_at: [] } });
  } catch (e) { toast(e.message); }
  jobsSnapshot = "";
  refreshJobs();
});

$("#jobs").addEventListener("click", (ev) => {
  const btn = ev.target.closest("button[data-act]");
  if (!btn) return;
  if (btn.dataset.act === "menu") openMenu(btn);
  else jobAction(btn.dataset.act, btn.closest(".job").dataset.id, btn);
});

/* ---------- "more" menu: one for the whole list, so redrawing jobs doesn't close it ---------- */

const jobMenu = $("#job-menu");
let menuJob = null;
let menuScroll = 0;

function openMenu(btn) {
  const job = jobsCache.find((j) => j.id === btn.closest(".job").dataset.id);
  menuJob = job.id;
  menuScroll = scrollY;
  const hasGcode = HAS_GCODE.includes(job.state);
  const idle = IDLE.includes(job.state);
  const dl = $('[data-act="download"]', jobMenu);
  dl.hidden = !hasGcode;
  dl.href = `/api/jobs/${job.id}/gcode`;
  $('[data-act="reslice"]', jobMenu).hidden = !job.options || !idle;
  $('[data-act="upload"]', jobMenu).hidden = !SENDABLE.includes(job.state);
  $('[data-act="delete"]', jobMenu).disabled = !idle;
  jobMenu.showPopover();
  const at = btn.getBoundingClientRect();
  const menu = jobMenu.getBoundingClientRect();
  jobMenu.style.left = `${Math.max(8, at.right - menu.width)}px`;
  jobMenu.style.top = `${at.bottom + menu.height + 8 > innerHeight ? Math.max(8, at.top - menu.height - 4) : at.bottom + 4}px`;
  $("a:not([hidden]), button:not([hidden]):not(:disabled)", jobMenu)?.focus({ preventScroll: true });
}
jobMenu.addEventListener("click", (e) => {
  const item = e.target.closest("[data-act]");
  if (!item) return;
  jobMenu.hidePopover();
  if (item.dataset.act !== "download") jobAction(item.dataset.act, menuJob, item);
});
// It stays where it opened, so close it once its button has clearly moved away.
window.addEventListener("scroll", () => {
  if (Math.abs(scrollY - menuScroll) > 24 && jobMenu.matches(":popover-open")) jobMenu.hidePopover();
}, { passive: true });

async function jobAction(act, id, btn) {
  const job = jobsCache.find((j) => j.id === id);
  if (!job) return;
  if (act === "view") {
    window.PrintBridgeViewer?.open(job, job.options ? "model" : "toolpaths");
    return;
  }
  if (act === "orig-size") {
    const usingOriginal = job.options.original_size;
    const factor = usingOriginal ? job.source_info.scale : 1 / job.source_info.scale;
    try {
      await api(`/api/jobs/${id}/reslice`, { method: "POST", json: {
        ...job.options, original_size: !usingOriginal, pause_at: scalePauses(job.options.pause_at, factor) } });
    } catch (e) { toast(e.message); }
    jobsSnapshot = "";
    refreshJobs();
    return;
  }
  if (act === "queue") {
    const ids = queuedJobs().map((j) => j.id);
    setQueue(ids.includes(id) ? ids.filter((i) => i !== id) : [...ids, id]);
    return;
  }
  if (act === "cal-save") {
    const value = Number($(".cal-pick", btn.closest(".job")).value);
    try {
      const r = await api(`/api/jobs/${id}/calibration/apply`, { method: "POST", json: { value } });
      toast(`Saved to the ${r.material.toUpperCase()} profile: ${Object.entries(r.saved).map(([k, v]) => `${k} = ${v}`).join(", ")}`, "ok");
      loadProfiles();
    } catch (e) { toast(e.message); }
    return;
  }
  try {
    if (act === "reslice") {
      await api(`/api/jobs/${id}/reslice`, { method: "POST", json: resliceOptions(job) });
    } else if (act === "delete") {
      if (!await ask({ title: `Delete ${job.name}?`, message: "The model and its G-code are removed from PrintBridge.", ok: "Delete", danger: true })) return;
      await api(`/api/jobs/${id}`, { method: "DELETE" });
    } else if (act === "dismiss") {
      await api(`/api/jobs/${id}/error`, { method: "DELETE" });
    } else if (act === "print") {
      await startPrint(job);
    } else {
      await api(`/api/jobs/${id}/send`, { method: "POST", json: { start: false } });
    }
  } catch (e) { toast(e.message); }
  jobsSnapshot = "";
  refreshJobs();
}
