/* Rushroom AB — Engineering & Compliance Platform: Storefront geometry
 *
 *   PortalGeometry.view(token, { isAdmin })   the action list: released CAD against the storefront's meshes
 *
 * docs/STOREFRONT_GEOMETRY.md (migration 0098). Lists only what someone must act on: a
 * conversion that failed, a part not linked to a mesh, a size that differs and waits for a
 * decision, an approved change waiting for the sandbox. A matching size is not listed.
 * Loaded on index.html only — never on supplier.html.
 */
(() => {
  const post = (token, action, body) => window.PortalAPI.post(token, action, body);

  function el(tag, attrs = {}, kids = []) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === "class") n.className = v;
      else if (k.startsWith("on") && typeof v === "function") n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v === true ? "" : v);
    }
    for (const c of [].concat(kids)) { if (c != null) n.appendChild(typeof c === "object" ? c : document.createTextNode(String(c))); }
    return n;
  }
  const MUTED = "color:var(--muted,#8b93a1)";
  const ROW = "display:flex;flex-wrap:wrap;gap:0.5rem 1rem;align-items:center;padding:0.55rem 0.6rem;border-bottom:1px solid var(--border,#e2e8f0);font-size:0.8125rem";
  const mm = (e) => (Array.isArray(e) ? e.map((v) => Number(v).toLocaleString("sv-SE", { maximumFractionDigits: 1 })).join(" × ") + " mm" : "—");
  const sorted = (e) => (Array.isArray(e) ? [...e].sort((a, b) => b - a) : e);
  const when = (iso) => (iso ? new Date(iso).toLocaleString("sv-SE", { dateStyle: "short", timeStyle: "short" }) : "");
  const short = (f) => String(f || "").replace("Wardrobe_", "");
  const PAGE = 50;

  const GROUPS = [
    ["export_failed", "Conversion failed"],
    ["export_stuck", "Conversion stuck"],
    ["no_step", "Released without a STEP file"],
    ["mesh_missing", "Mesh gone from the storefront"],
    ["differs", "Size differs from the storefront"],
    ["unlinked", "Not linked to a storefront mesh"],
    ["approved", "Approved, waiting for the sandbox"],
    ["in_sandbox", "In the sandbox, waiting for Johan"],
  ];

  function partLabel(i) {
    return el("span", { style: "font-weight:600;min-width:16rem" }, [
      i.name, el("span", { style: MUTED + ";font-weight:400" }, ` · rev ${i.revision}${i.part_number ? " · " + i.part_number : ""}`),
    ]);
  }
  const where = (i) => el("span", {}, `${short(i.module_file)} › ${i.node_name}`);

  function view(token, opts = {}) {
    const isAdmin = !!opts.isAdmin;
    const box = el("div", { class: "geometry-page", style: "max-width:72rem" });
    const status = el("p", { role: "status", style: "min-height:1.2em;font-size:0.8125rem" });
    const shown = {};
    let filter = "";
    let data = null;

    const say = (text, bad) => { status.textContent = text || ""; status.style.color = bad ? "var(--danger,#c0392b)" : ""; };
    async function act(action, body, done) {
      say("");
      try { await post(token, action, body); say(done); await load(); }
      catch (ex) { say(ex.message, true); }
    }

    function rowFor(i) {
      const row = el("div", { style: ROW });
      const kids = [partLabel(i)];
      if (i.kind === "export_failed" || i.kind === "export_stuck") {
        kids.push(el("span", { style: "flex:1" }, i.kind === "export_failed" ? i.error : `Running since ${when(i.claimed_at)} on ${i.claimed_by || "a worker"}`));
        kids.push(el("button", { class: "btn btn-sm", type: "button", onclick: () => act("retryGeometryExport", { cad_model_revision_id: i.cad_model_revision_id }, "The worker takes it again on its next poll.") }, "Retry"));
      } else if (i.kind === "no_step") {
        kids.push(el("span", { style: "flex:1" }, "Send the STEP from Fusion"));
      } else if (i.kind === "mesh_missing") {
        kids.push(where(i), el("span", { style: "flex:1" }));
        kids.push(el("button", { class: "btn btn-sm", type: "button", onclick: () => act("unlinkStorefrontGeometry", { link_id: i.link_id }, "Unlinked. The part is listed to link again.") }, "Unlink"));
      } else if (i.kind === "differs" || i.kind === "approved") {
        kids.push(where(i));
        kids.push(el("span", {}, ["Part ", el("strong", {}, mm(sorted(i.cad_extents_mm)))]));
        kids.push(el("span", {}, ["Storefront ", el("strong", {}, mm(sorted(i.node_extents_mm)))]));
        kids.push(el("span", { style: i.large ? "color:var(--danger,#c0392b);font-weight:600" : "" }, `Δ ${i.deltas.map((d) => (d > 0 ? "+" : "") + d).join(" / ")} mm`));
        const warn = (i.warnings || []).map((w) => el("div", { style: "flex-basis:100%;font-size:0.75rem;color:var(--warning,#b7791f)" }, w.text));
        if (i.kind === "differs") {
          if (i.earlier) warn.push(el("div", { style: "flex-basis:100%;font-size:0.75rem;" + MUTED }, `${i.earlier.decision === "approved" ? "Approved" : "Kept"} ${when(i.earlier.decided_at)} against an older storefront file`));
          const note = el("input", { class: "up-text", type: "text", placeholder: i.large ? "Why the new size is right (required)" : "Note", "aria-label": "Note", style: "flex:1;min-width:12rem" });
          const decide = (decision) => act("decideStorefrontGeometry", {
            link_id: i.link_id, cad_model_revision_id: i.cad_model_revision_id, node_glb_sha256: i.node_glb_sha256, decision, note: note.value,
          }, decision === "approved" ? "Approved. It waits for the sandbox." : "Kept. The storefront stays as it is.");
          kids.push(note);
          if (isAdmin) kids.push(el("button", { class: "btn btn-sm btn-primary", type: "button", onclick: () => decide("approved") }, "Approve for sandbox"));
          kids.push(el("button", { class: "btn btn-sm", type: "button", onclick: () => decide("rejected") }, "Keep storefront"));
        }
        kids.push(...warn);
      } else if (i.kind === "unlinked") {
        kids.push(el("span", {}, mm(sorted(i.extents_mm))));
        kids.push(...linkControls(i));
      } else if (i.kind === "in_sandbox") {
        kids.push(where(i));
        kids.push(/^https:\/\//.test(i.sandbox_ref || "") ? el("a", { href: i.sandbox_ref, target: "_blank", rel: "noopener" }, "Sandbox") : el("span", {}, i.sandbox_ref || ""));
        kids.push(el("span", { style: MUTED }, when(i.sandbox_at)));
      }
      kids.forEach((k) => row.appendChild(k));
      return row;
    }

    function linkControls(i) {
      const picks = new Set();
      const boxes = (i.proposals || []).slice(0, 12).map((p) => {
        const id = `g-${i.component_id}-${p.module_file}-${p.node_name}`.replace(/[^\w-]/g, "_");
        const cb = el("input", { type: "checkbox", id, onchange: () => { const k = JSON.stringify([p.module_file, p.node_name]); cb.checked ? picks.add(k) : picks.delete(k); } });
        return el("label", { for: id, style: "display:inline-flex;gap:0.25rem;align-items:center" }, [cb, `${short(p.module_file)} › ${p.node_name}`]);
      });
      const free = (data.nodes || []).filter((n) => !n.linked);
      const sel = el("select", { class: "up-text", "aria-label": "Other mesh", style: "max-width:16rem" },
        [el("option", { value: "" }, boxes.length ? "Other mesh…" : "Choose mesh…"),
          ...free.map((n) => el("option", { value: JSON.stringify([n.module_file, n.node_name]) }, `${short(n.module_file)} › ${n.node_name} (${mm(sorted(n.extents_mm))})`))]);
      const link = el("button", { class: "btn btn-sm btn-primary", type: "button", onclick: () => {
        const chosen = new Set(picks);
        if (sel.value) chosen.add(sel.value);
        if (!chosen.size) return say("Tick or choose a mesh first.", true);
        act("linkStorefrontGeometry", { component_id: i.component_id, links: [...chosen].map((k) => { const [module_file, node_name] = JSON.parse(k); return { module_file, node_name }; }) }, "Linked.");
      } }, "Link");
      const reason = el("input", { class: "up-text", type: "text", placeholder: "Reason", "aria-label": "Why not on the storefront", style: "width:10rem" });
      const none = el("button", { class: "btn btn-sm", type: "button", onclick: () => act("linkStorefrontGeometry", { component_id: i.component_id, not_in_storefront: true, reason: reason.value }, "Marked as not on the storefront.") }, "Not on storefront");
      return [el("span", { style: "display:flex;flex-wrap:wrap;gap:0.5rem;flex-basis:100%" }, [...boxes, sel, link, el("span", { style: "flex:1" }), reason, none])];
    }

    function render() {
      const items = (data.items || []).filter((i) => !filter || `${i.name} ${i.part_number || ""} ${i.node_name || ""}`.toLowerCase().includes(filter));
      const parts = [];
      if (data.worker_away && data.waiting) {
        parts.push(el("p", { class: "error", style: "font-size:0.8125rem" },
          `${data.waiting} released revision${data.waiting === 1 ? "" : "s"} wait for the geometry worker. Start it on the Mac (tools/geometry-worker)${data.worker_seen_at ? "; last seen " + when(data.worker_seen_at) : ""}.`));
      }
      for (const [kind, title] of GROUPS) {
        const list = items.filter((i) => i.kind === kind);
        if (!list.length) continue;
        const n = shown[kind] || PAGE;
        parts.push(el("h3", { style: "margin:1.25rem 0 0.25rem;font-size:0.9375rem" }, `${title} (${list.length})`));
        parts.push(el("div", {}, list.slice(0, n).map(rowFor)));
        if (list.length > n) parts.push(el("button", { class: "btn btn-sm", type: "button", style: "margin-top:0.4rem", onclick: () => { shown[kind] = n + PAGE; render(); } }, `Show ${Math.min(PAGE, list.length - n)} more`));
      }
      if (!parts.length) parts.push(el("p", { style: MUTED }, "Nothing to act on."));
      body.replaceChildren(...parts);
    }

    const search = el("input", { class: "up-text", type: "search", placeholder: "Filter by part or mesh", "aria-label": "Filter", style: "width:16rem",
      oninput: () => { filter = search.value.trim().toLowerCase(); if (data) render(); } });
    const body = el("div", {}, el("div", { class: "loading" }, "Loading…"));
    box.append(
      el("div", { style: "display:flex;gap:1rem;align-items:center;justify-content:space-between" }, [
        el("h1", { class: "var-title", style: "margin:0" }, "Storefront geometry"), search,
      ]),
      status, body,
    );

    async function load() {
      try { data = await post(token, "listStorefrontGeometry", {}); render(); }
      catch (ex) { body.replaceChildren(el("p", { class: "error" }, ex.message)); }
    }
    load();
    return box;
  }

  window.PortalGeometry = { view };
})();
