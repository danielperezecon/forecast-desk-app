"use strict";

const $ = id => document.getElementById(id);
const set = (id, value) => { $(id).textContent = value; };
const units = n => n.toLocaleString("en-US");
const money = cents => (cents / 100).toLocaleString("en-US", {
  style: "currency", currency: "USD", minimumFractionDigits: cents % 100 ? 2 : 0
});
const pct = bps => (bps / 100).toLocaleString("en-US", { maximumFractionDigits: 2 }) + "%";
const cap = str => str.charAt(0).toUpperCase() + str.slice(1);
const savedStage = { draft: "Draft", pending: "Pending review", approved: "Approved" };
const actions = { seed: "Review created", submit: "Offer submitted", approve: "Offer approved", late: "Late usage recorded" };
let saved = null;
let preview = null;
let busy = false;
let previewRequest = null;
let needsRefresh = false;

function message(text = "", failed = false) {
  set("status", failed ? "" : text);
  set("error", failed ? text : "");
  $("error").hidden = !failed;
}

async function request(path, options = {}) {
  const response = await fetch(path, { cache: "no-store", ...options });
  const result = await response.json();
  if (!response.ok) {
    const err = new Error(result.error || "Review request failed.");
    err.status = response.status;
    throw err;
  }
  return result;
}

function reportFailure(error) {
  needsRefresh = error.status === 409 || !error.status;
  const detail = error.status === 403 ? "Action denied for this role. " : "";
  message(detail + error.message + (needsRefresh ? " Refresh the saved review before continuing." : ""), true);
}

function controls() {
  const role = $("role").value;
  $("role").disabled = busy;
  $("refresh").disabled = busy;
  $("refresh").setAttribute("aria-busy", String(busy));
  if (!saved) return;
  const draft = saved.stage === "draft";
  const pending = saved.stage === "pending";
  const late = saved.history.some(item => item.action === "late");
  const locked = busy || needsRefresh;
  $("discount").disabled = !draft || role !== "seller" || locked;
  $("submit").hidden = !draft;
  $("submit").disabled = role !== "seller" || locked || !!previewRequest;
  $("approve").hidden = !pending;
  $("approve").disabled = role !== "reviewer" || locked;
  $("approved").hidden = saved.stage !== "approved";
  $("reset").hidden = !preview && !previewRequest;
  $("reset").disabled = locked;
  $("late").disabled = locked || role !== "reviewer" || late;
  set("late", late ? "Event recorded" : "Record late event");
  set("late-info", late
    ? "Day 18 received 10,000 additional production units. This one-time correction reset the offer to draft."
    : "A reviewer can add 10,000 production units to day 18. This saves the event and resets any approval to draft.");
  let hint = draft
    ? (role === "seller" ? "Preview a discount before submitting." : "Select Seller to edit and submit the draft.")
    : pending
      ? (role === "reviewer" ? "Approval saves the reviewed price." : "Select Reviewer to approve the saved offer.")
      : "This price is saved. No further approval is needed.";
  if (role === "viewer") hint = "Viewer is read-only. " + hint;
  if (needsRefresh) hint = "Refresh the saved review to continue.";
  set("hint", hint);
}

// A small SVG waterfall. Each reduction begins at the previous bar's top.
// The striped segment extends the eligible base through the rest of the month.
function drawChart() {
  const s = preview || saved?.summary;
  if (!s) return;
  const width = Math.max(250, Math.round($("chart").getBoundingClientRect().width));
  const compact = width < 440;
  const height = compact ? 202 : 223;
  const bottom = height - 31;
  const left = compact ? 0 : 39;
  const step = (width - left) / 5;
  const bar = Math.round(step * (compact ? .66 : .60));
  const x = i => left + step * (i + .5);
  const ceiling = Math.ceil(Math.max(s.raw, s.forecast) / 50000) * 50000 || 50000;
  const y = n => bottom - (bottom - 26) * n / ceiling;
  const short = n => Math.abs(n) >= 1000 ? Number((n / 1000).toFixed(1)) + "k" : String(n);
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  function add(tag, attrs, text, parent = svg) {
    const el = document.createElementNS(svg.namespaceURI, tag);
    for (const [k,v] of Object.entries(attrs)) el.setAttribute(k, String(v));
    if (text !== undefined) el.textContent = text;
    parent.appendChild(el);
    return el;
  }
  svg.setAttribute("viewBox", [0,0,width,height].join(" "));
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", [
    units(s.raw) + " raw units", units(s.duplicate) + " duplicate units removed",
    units(s.sandbox) + " sandbox units removed", units(s.eligible) + " eligible units",
    units(s.forecast - s.eligible) + " additional units projected", units(s.forecast) + " forecast units"
  ].join(", "));
  const pattern = add("pattern", { id:"hatch", width:6, height:6, patternUnits:"userSpaceOnUse", patternTransform:"rotate(35)" });
  add("rect", { width:6, height:6, fill:"#c3ebdc" }, undefined, pattern);
  add("rect", { width:2, height:6, fill:"#71b6a2" }, undefined, pattern);
  const label = (cx,cy,value,color="#516871",weight=500,size=12) =>
    add("text",{ x:cx, y:cy, fill:color, "font-size":size, "font-weight":weight, "text-anchor":"middle" },value);
  for (let i=0; i<=4; i++) {
    const val = ceiling*i/4;
    add("line",{ x1:left, x2:width, y1:y(val), y2:y(val), stroke:i ? "#e5edeb" : "#c2cfcd" });
    if (!compact) label(15, y(val)+4, short(val), "#526d71", 450, 11);
  }
  const bridge = [
    ["Raw", 0, s.raw, "#6e8d98"],
    [compact ? "Repeat" : "Duplicates", s.raw, s.raw - s.duplicate, "#cf7955"],
    ["Sandbox", s.raw - s.duplicate, s.eligible, "#d9955c"],
    ["Eligible", 0, s.eligible, "#2a8579"],
    ["Forecast", 0, s.forecast, "#075950"]
  ];
  bridge.forEach(([name,from,to,color],i) => {
    const top = y(Math.max(from,to));
    const decrease = from > to;
    if (i < 4) {
      add("line",{ x1:x(i)+bar/2, x2:x(i+1)-bar/2, y1:y(to), y2:y(to),
        stroke:"#728b8a", "stroke-dasharray":"3 3" });
    }
    const block = {x:x(i)-bar/2, width:bar, y:top, height:Math.abs(y(to)-y(from)), rx:4};
    add("rect", { ...block, fill:color });
    if (i===4) {
      add("rect", { ...block, height:y(s.eligible)-top, fill:"url(#hatch)" });
      add("line",{ x1:x(i)-bar/2, x2:x(i)+bar/2, y1:y(s.eligible), y2:y(s.eligible), stroke:"#fff" });
    }
    label(x(i),top-8,(decrease ? "−" : "")+short(Math.abs(to-from)),decrease ? "#9b452d" : "#143d3b",700,compact?11:13);
    label(x(i),bottom+20,name,"#405c63",500,width<355 ? 10 : 12);
  });
  $("chart").replaceChildren(svg);
}

function addRow(body, cells, numericFrom, tagIndex = -1) {
  const row = body.insertRow();
  cells.forEach((value,i) => {
    const cell = row.insertCell();
    if (i>=numericFrom) cell.className = "num";
    const field = i===tagIndex ? document.createElement("span") : cell;
    if (field !== cell) {
      field.className = "tag " + value.toLowerCase();
      cell.append(field);
    }
    field.textContent = value;
  });
}

function renderRecords() {
  const s = saved.summary;
  $("lines").replaceChildren();
  for (const line of s.lines) {
    addRow($("lines"), [line.id, line.day, cap(line.kind), cap(line.status),
      units(line.units), units(line.status === "eligible" ? line.units : 0)],4,3);
  }
  set("event-count", s.lines.length + " events");
  set("raw-total", units(s.raw));
  set("clean-total", units(s.eligible));
  $("history").replaceChildren();
  for (const h of saved.history) {
    const date = new Date(h.at);
    const stamp = Number.isNaN(date.valueOf()) ? h.at : date.toISOString().slice(0,19).replace("T"," ");
    addRow($("history"), ["v" + h.version, actions[h.action] || h.action, cap(h.actor), stamp,
      units(h.forecast), pct(h.discountBps), money(h.quoteCents)],4);
  }
  const count = saved.history.length;
  set("history-count", count + (count===1 ? " entry" : " entries"));
  $("empty").hidden = !!count;
  $("audit-table").hidden = !count;
}

function render() {
  const s = preview || saved.summary;
  $("review").hidden = false;
  set("account", saved.account);
  set("version", "Version " + saved.version);
  set("stage", savedStage[saved.stage]);
  $("stage").className = "tag " + saved.stage;
  const needsReview = s.approvalNeeded;
  const draft = saved.stage === "draft";
  const pending = saved.stage === "pending";
  const discount = pct(s.discountBps);
  set("decision", draft
    ? (needsReview ? "Send this offer for review before committing." : "The offer qualifies for automatic approval on submission.")
    : pending ? "A reviewer must approve the saved offer." : "Approved at " + discount + " off the fixed commitment.");
  set("forecast", units(s.forecast));
  set("delta", units(Math.abs(s.naiveForecast - s.forecast)) + " fewer units");
  set("naive", "vs. " + units(s.naiveForecast) + " unfiltered");
  set("calculation", units(s.eligible) + " eligible ÷ 20 days × 30 days. Stripes add " +
    units(s.forecast - s.eligible) + " projected units.");
  set("utilization", pct(s.utilizationBps));
  $("meter").value = s.utilizationBps / 100;
  const gap = 200000 - s.forecast;
  set("pace", "At this pace, " + units(Math.abs(gap)) + (gap>=0
    ? " of the next 200,000 units would go unused." : " units would exceed the next commitment."));
  set("quote", money(s.quoteCents));
  set("preview-label", preview ? "Unsaved preview" : "Saved");
  $("discount").value = s.discountBps / 100;
  $("discount").setAttribute("aria-valuetext", discount);
  set("rate", discount);
  set("list", "List " + money(s.listCents));
  set("savings", money(s.listCents - s.quoteCents) + " off");
  const reasons = [];
  if (s.discountBps>1000) reasons.push(discount + " exceeds the 10% discount limit");
  if (s.utilizationBps<8000) reasons.push(pct(s.utilizationBps) + " is below 80% utilization");
  $("policy").className = "policy" + (needsReview && (draft || pending) ? " required" : "");
  set("route", needsReview ? (draft || pending ? "Reviewer required" : "Exception approved") : "Within policy");
  set("reason", reasons.length ? reasons.join(" and ") + "." : "Price and estimated usage meet both limits.");
  set("submit", needsReview ? "Submit for review" : "Submit for automatic approval");
  controls();
  drawChart();
}

function loadSaved(review) {
  saved = review;
  preview = null;
  needsRefresh = false;
  render();
  renderRecords();
}

function cancelPreview() {
  previewRequest?.abort();
  previewRequest = null;
}

async function refresh() {
  cancelPreview();
  busy = true;
  controls();
  message();
  try {
    const result = await request("/api/v1/review");
    if (saved) message("Saved review refreshed. Showing version " + result.version + ".");
    loadSaved(result);
  } catch (error) {
    reportFailure(error);
  } finally {
    busy = false;
    controls();
  }
}

async function simulate() {
  if ($("discount").disabled) return;
  cancelPreview();
  const bps = Number($("discount").value) * 100;
  message();
  preview = null;
  if (bps === saved.summary.discountBps) {
    render();
    return;
  }
  const controller = new AbortController();
  previewRequest = controller;
  set("rate", pct(bps));
  $("discount").setAttribute("aria-valuetext", pct(bps));
  set("preview-label","Updating…");
  controls();
  try {
    const result = await request("/api/v1/review?discountBps=" + bps, {signal:controller.signal});
    if (controller.signal.aborted) return;
    if (result.version !== saved.version || result.stage !== saved.stage) {
      needsRefresh = true;
      message("The saved review changed. Refresh the review to see the new version.", true);
    } else {
      preview = result.summary;
    }
  } catch (error) {
    if (!controller.signal.aborted) reportFailure(error);
  } finally {
    if (controller === previewRequest) {
      previewRequest = null;
      render();
    }
  }
}

async function act(action) {
  if (busy || needsRefresh || previewRequest || $(action).disabled || $(action).hidden) return;
  busy = true;
  controls();
  message();
  const previous = saved.version;
  const discountBps = (action==="submit" && preview ? preview : saved.summary).discountBps;
  try {
    const result = await request("/api/v1/actions", {
      method: "POST",
      headers: {"Content-Type":"application/json","X-Demo-Role": $("role").value},
      body: JSON.stringify({action, version:previous, discountBps})
    });
    loadSaved(result);
    if (action === "late") {
      const correction = result.version === previous + 1 &&
        result.history[0].action === "late" && result.stage === "draft";
      message(correction ? "Late usage recorded. The offer is in draft."
        : "Already recorded. No changes were made.");
    } else {
      message(result.stage === "approved" ? "Offer approved. The decision is saved in the audit trail."
        : "Offer submitted. Select Reviewer to review and approve.");
    }
  } catch (error) {
    reportFailure(error);
  } finally {
    busy = false;
    controls();
  }
}

$("refresh").addEventListener("click", refresh);
$("discount").addEventListener("input", simulate);
$("role").addEventListener("change", () => {
  const unsaved = preview || previewRequest;
  cancelPreview();
  preview = null;
  if (unsaved && !needsRefresh) message("Role changed. The previous unsaved preview was discarded.");
  if (saved) render();
});
$("reset").addEventListener("click", () => {
  cancelPreview();
  preview = null;
  render();
  message("Saved discount restored.");
});
for (const name of ["submit","approve","late"]) $(name).addEventListener("click", () => act(name));
if (typeof ResizeObserver === "function") new ResizeObserver(drawChart).observe($("chart"));
else window.addEventListener("resize", drawChart);
refresh();
