"use strict";
// Shared helpers: DOM shortcuts, the API client and formatting.
// Classic scripts (not modules): they share top-level names and load in order.

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const STATE_CLASS = {
  queued: "busy", slicing: "busy", sending: "busy", printing: "busy",
  ready: "ok", sent: "ok", printed: "ok", failed: "bad", stopped: "warn",
};
const HAS_GCODE = ["ready", "sent", "printing", "printed", "stopped"];
const IDLE = ["ready", "failed", "sent", "printed", "stopped"];

async function api(path, opts = {}) {
  if (opts.json !== undefined) {
    opts = { ...opts, body: JSON.stringify(opts.json), headers: { "Content-Type": "application/json" } };
    delete opts.json;
  }
  const res = await fetch(path, opts);
  if (res.status === 401) {
    location.replace("/login");
    throw new Error("Signed out");
  }
  if (!res.ok) {
    let detail = res.statusText;
    let code;
    try {
      const body = await res.json();
      if (body.detail && typeof body.detail === "object" && !Array.isArray(body.detail)) {
        code = body.detail.code;
        body.detail = body.detail.message;
      }
      detail = typeof body.detail === "string" ? body.detail
        : Array.isArray(body.detail) ? body.detail.map((d) => `${d.loc?.slice(-1)[0] ?? ""}: ${d.msg}`).join("; ")
        : JSON.stringify(body.detail);
    } catch { /* non-JSON error */ }
    throw Object.assign(new Error(detail), { code });
  }
  return res.status === 204 ? null : res.json();
}

function fmtDuration(sec) {
  if (sec == null || !isFinite(sec)) return "";
  sec = Math.round(sec);
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60);
  return h ? `${h}h ${m}m` : `${m}m ${sec % 60}s`;
}

/* hours and minutes only, for planning */
function fmtTime(sec) {
  const min = Math.max(1, Math.round(sec / 60));
  return min >= 60 ? `${Math.floor(min / 60)}h ${min % 60}m` : `${min}m`;
}
const fmtClock = (ms) => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const fmtDay = (sec) => new Date(sec * 1000).toLocaleDateString([], { month: "short", day: "numeric" });
const fmtDims = (size) => `${size.map((v) => v.toFixed(1)).join(" × ")} mm`;

/* fill a <dl> with [term, value] pairs */
function fillFacts(dl, facts) {
  dl.replaceChildren(...facts.flatMap(([term, value]) => [
    Object.assign(document.createElement("dt"), { textContent: term }),
    Object.assign(document.createElement("dd"), { textContent: value }),
  ]));
}

function fmtTemp(t) {
  if (t.actual == null) return "—";
  const target = t.target ? ` / ${Math.round(t.target)}` : "";
  return `${t.actual.toFixed(0)}${target} °C`;
}

function fmtSize(bytes) {
  if (bytes == null) return "";
  if (bytes < 1e3) return `${bytes} B`;
  if (bytes < 1e6) return `${(bytes / 1e3).toFixed(0)} KB`;
  return `${(bytes / 1e6).toFixed(1)} MB`;
}

/* ---------- messages and questions, instead of the browser's own pop-ups ---------- */

/* A short message in the corner. Errors stay longer. */
function toast(message, kind = "bad") {
  const el = Object.assign(document.createElement("div"), { className: `toast ${kind}` });
  el.setAttribute("role", kind === "bad" ? "alert" : "status");
  const close = Object.assign(document.createElement("button"), { type: "button", className: "ghost small-btn", textContent: "✕" });
  close.setAttribute("aria-label", "Dismiss");
  close.addEventListener("click", () => el.remove());
  el.append(Object.assign(document.createElement("span"), { textContent: message }), close);
  // Everything outside an open dialog is covered and can't be clicked, so show it inside.
  const host = $$("dialog[open]").pop() ?? document.body;
  let stack = $(":scope > .toasts", host);
  if (!stack) {
    stack = Object.assign(document.createElement("div"), { className: "toasts" });
    host.append(stack);
  }
  stack.append(el);
  setTimeout(() => el.remove(), kind === "bad" ? 12000 : 5000);
}

/* Ask for confirmation, or for text when `input` is given.
   Resolves to true or the text, and to false or null when cancelled. */
function ask({ title, message = "", ok = "OK", cancel = "Cancel", danger = false, input }) {
  const d = $("#ask");
  const field = $("#ask-input");
  const wantsText = input !== undefined;
  $("#ask-title").textContent = title;
  $("#ask-message").textContent = message;
  $("#ask-message").hidden = !message;
  field.hidden = !wantsText;
  field.required = wantsText;
  field.value = input ?? "";
  $("#ask-ok").textContent = ok;
  $("#ask-cancel").textContent = cancel;
  $("#ask-ok").className = danger ? "danger-solid" : "primary";
  d.returnValue = "";
  d.showModal();
  if (wantsText) field.select();
  else (danger ? $("#ask-cancel") : $("#ask-ok")).focus();
  return new Promise((resolve) => {
    d.addEventListener("close", () => {
      const yes = d.returnValue === "ok";
      resolve(wantsText ? (yes ? field.value.trim() : null) : yes);
    }, { once: true });
  });
}
document.addEventListener("click", (e) => { if (e.target.closest("[data-close]")) e.target.closest("dialog").close(); });
