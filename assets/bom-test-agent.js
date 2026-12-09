/* Rushroom AB — Engineering & Compliance Platform: BOM → Test agent
 *
 *   PortalBomTest.view(token)   the BOM test agent's latest run, live while it runs
 *
 * docs/BOM_TEST_AGENT.md (migration 0100). The agent runs every BOM action against a
 * throwaway copy and reports here. The page lists only what someone must act on: each
 * gap with what was expected, what happened and the proposed fix, worst first; then
 * what has no scenario yet. Passed checks are not listed.
 * Loaded on index.html only — never on supplier.html.
 */
(() => {
  const post = (token, action, body) => window.PortalAPI.post(token, action, body);
  // One button per agent (Matte, 2026-12-09). Each opens the agent's workflow, where "Run workflow" starts it.
  const ACTIONS = "https://github.com/rushroomvalcyra/rushroom-compliance-portal/actions/workflows/";
  const AGENTS = [["Start a test run", "bom-test-agent.yml", true], ["Start a fix run", "bom-fix-agent.yml"], ["Start a review", "bom-review-agent.yml"]];
  const LIVE_MS = 2000;   // while a run reports
  const IDLE_MS = 20000;  // waiting for the next run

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
  const when = (iso) => (iso ? new Date(iso).toLocaleString("sv-SE", { dateStyle: "short", timeStyle: "short" }) : "");
  const SEVERITY = [["critical", "Critical", "var(--danger,#c0392b)"], ["high", "High", "var(--warning,#b7791f)"], ["medium", "Medium", "inherit"], ["low", "Low", "inherit"]];
  const STATE = { running: "Running", done: "Finished", failed: "Did not finish", stopped: "Stopped reporting" };
  const LONG = 420;

  function longText(text) {
    const s = String(text ?? "");
    if (s.length <= LONG) return el("span", {}, s);
    const span = el("span", {}, s.slice(0, LONG) + "… ");
    const more = el("button", { class: "btn btn-sm", type: "button", onclick: () => { span.replaceChildren(document.createTextNode(s)); } }, "Show all");
    span.appendChild(more);
    return span;
  }

  function gapCard(g, colour) {
    const line = (label, value) => el("div", { style: "display:grid;grid-template-columns:5.5rem 1fr;gap:0.5rem;font-size:0.8125rem;margin-top:0.2rem" }, [el("span", { style: MUTED }, label), el("span", { style: "overflow-wrap:anywhere" }, [value])]);
    const where = [g.group, g.scenario, g.action].filter(Boolean).join(" · ");
    return el("div", { style: `border-left:3px solid ${colour === "inherit" ? "var(--border,#e2e8f0)" : colour};padding:0.55rem 0.75rem;margin:0 0 0.6rem;background:var(--surface,transparent)` }, [
      el("div", { style: "font-weight:600;font-size:0.875rem" }, [g.title, g.is_new ? el("span", { style: "margin-left:0.5rem;font-size:0.6875rem;font-weight:700;color:var(--danger,#c0392b)" }, "NEW") : null]),
      el("div", { style: MUTED + ";font-size:0.75rem" }, where),
      line("Expected", longText(g.expected)),
      line("Actual", longText(g.actual)),
      g.fix ? line("Fix", longText(g.fix)) : null,
      g.source ? line("Rule from", el("span", { style: MUTED }, g.source)) : null,
    ]);
  }

  function markdown(d) {
    const L = [`# BOM test agent: gap report`, "", `Run ${when(d.run.started_at)}, commit ${String(d.run.commit || "").slice(0, 7)} on ${d.run.branch || ""}.`, ""];
    for (const [sev, title] of SEVERITY) {
      const list = d.gaps.filter((g) => g.severity === sev);
      if (!list.length) continue;
      L.push(`## ${title}`, "");
      for (const g of list) L.push(`### ${g.title}`, "", `- Where: ${[g.group, g.scenario, g.action].filter(Boolean).join(" · ")}`, `- Expected: ${g.expected}`, `- Actual: ${g.actual}`, g.fix ? `- Proposed fix: ${g.fix}` : "", g.source ? `- Rule from: ${g.source}` : "", "");
    }
    if (d.uncovered.length) L.push("## No scenario yet", "", ...d.uncovered.map((u) => `- ${u.action}: ${u.actual}`));
    return L.filter((x) => x !== "").join("\n").replace(/\n(#+ )/g, "\n\n$1");
  }

  function view(token) {
    const box = el("div", { class: "bom-test-page", style: "max-width:72rem" });
    const status = el("p", { role: "status", "aria-live": "polite", style: "min-height:1.2em;font-size:0.8125rem;margin:0.5rem 0" });
    const body = el("div", {}, el("div", { class: "loading" }, "Loading…"));
    const picker = el("select", { class: "up-text", "aria-label": "Run", style: "max-width:22rem", onchange: () => { chosen = picker.value || null; load(); } });
    const copy = el("button", { class: "btn btn-sm", type: "button", onclick: async () => {
      if (!data?.run) return;
      try { await navigator.clipboard.writeText(markdown(data)); copy.textContent = "Copied"; setTimeout(() => { copy.textContent = "Copy gap report"; }, 1500); } catch { /* clipboard refused */ }
    } }, "Copy gap report");
    let chosen = null; // null = follow the latest run
    let data = null; let timer = null; let open = false; let lastRuns = "";

    function render() {
      if (!data || !data.run) {
        status.textContent = "";
        body.replaceChildren(el("p", { style: MUTED }, "No run yet."));
        return;
      }
      const r = data.run;
      const bad = r.state === "failed" || r.state === "stopped";
      status.style.color = bad ? "var(--danger,#c0392b)" : "";
      status.textContent = r.state === "running" ? `Running: ${r.phase || "starting"}` : bad ? `${STATE[r.state]}: ${r.phase || ""}` : "";
      const parts = [];
      // The fix agent (docs/BOM_FIX_AGENT.md): only what waits for someone.
      const fx = data.fix; const row = "display:flex;gap:1rem;align-items:baseline;padding:0.4rem 0;border-bottom:1px solid var(--border,#e2e8f0);font-size:0.875rem";
      if (fx && (fx.review.length || fx.needs_person.length || fx.working.length)) {
        parts.push(el("h3", { style: "margin:0.5rem 0 0.25rem;font-size:0.9375rem" }, "Fix agent"));
        parts.push(el("div", {}, [
          ...fx.working.map((c) => el("div", { style: row }, [el("span", { style: "flex:1" }, c.title), el("span", { style: MUTED }, `${c.status === "judging" ? "Test agent is checking" : "Repairing"}, round ${c.round}`)])),
          ...fx.review.map((c) => el("div", { style: row }, [el("span", { style: "flex:1;font-weight:600" }, c.title), el("a", { class: "btn btn-sm", href: c.pull_url, target: "_blank", rel: "noopener" }, "Review the fix")])),
          ...fx.needs_person.map((c) => el("div", { style: row }, [el("span", { style: "flex:1;font-weight:600;color:var(--danger,#c0392b)" }, c.title), el("span", { style: "flex:2" }, longText(`Not repaired: ${c.why || ""}`))])),
        ]));
      }
      // The review agent (docs/BOM_REVIEW_AGENT.md): a pull request it left to a person, and merges that are not deployed.
      const rv = data.review;
      if (rv && (rv.decide.length || rv.deploy.length)) {
        parts.push(el("h3", { style: "margin:1.25rem 0 0.25rem;font-size:0.9375rem" }, "Review agent"));
        parts.push(el("div", {}, [
          ...rv.decide.map((c) => el("div", { style: row }, [el("span", { style: "flex:1;font-weight:600" }, c.title), el("span", { style: "flex:2" }, longText(c.reasons.join(" · "))), el("a", { class: "btn btn-sm", href: c.pull_url, target: "_blank", rel: "noopener" }, "Decide")])),
          ...rv.deploy.map((c) => el("div", { style: row }, [el("a", { style: "flex:1;font-weight:600", href: c.pull_url, target: "_blank", rel: "noopener" }, c.title), el("span", { style: "flex:2" }, `Merged, not deployed: ${c.deploy}`)])),
          rv.deploy.length ? el("div", { style: "padding:0.5rem 0" }, el("button", { class: "btn btn-sm", type: "button", onclick: async (ev) => {
            ev.target.disabled = true;
            try { await post(token, "markBomReviewDeployed", {}); await load(); } catch (ex) { ev.target.disabled = false; window.alert(ex.message); }
          } }, "Mark as deployed")) : null,
        ]));
      }
      for (const [sev, title, colour] of SEVERITY) {
        const list = data.gaps.filter((g) => g.severity === sev);
        if (!list.length) continue;
        parts.push(el("h3", { style: `margin:1.25rem 0 0.5rem;font-size:0.9375rem;color:${colour}` }, `${title} (${list.length})`));
        parts.push(el("div", {}, list.map((g) => gapCard(g, colour))));
      }
      if (data.fixed.length) {
        parts.push(el("h3", { style: "margin:1.25rem 0 0.25rem;font-size:0.9375rem" }, `Fixed since the run before (${data.fixed.length})`));
        parts.push(el("ul", { style: "font-size:0.8125rem;margin:0;padding-left:1.1rem" }, data.fixed.map((k) => el("li", {}, k))));
      }
      if (data.uncovered.length) {
        const list = el("div", { style: open ? "" : "display:none" }, data.uncovered.map((u) => el("div", { style: "display:flex;gap:1rem;padding:0.3rem 0;border-bottom:1px solid var(--border,#e2e8f0);font-size:0.8125rem" }, [
          el("span", { style: "font-weight:600;min-width:17rem" }, u.action), el("span", { style: "flex:1" }, u.actual), el("span", { style: MUTED }, u.source || ""),
        ])));
        const toggle = el("button", { class: "btn btn-sm", type: "button", "aria-expanded": String(open), onclick: () => { open = !open; render(); } }, open ? "Hide" : "Show");
        parts.push(el("h3", { style: "margin:1.25rem 0 0.25rem;font-size:0.9375rem;display:flex;gap:0.75rem;align-items:center" }, [`No scenario yet (${data.uncovered.length})`, toggle]));
        parts.push(list);
      }
      if (!parts.length) parts.push(el("p", { style: MUTED }, r.state === "running" ? "No gap so far." : "Nothing to act on."));
      body.replaceChildren(...parts);
    }

    function fillPicker(runs) {
      const sig = JSON.stringify(runs.map((r) => [r.id, r.state, r.summary?.gaps]));
      if (sig === lastRuns) return;
      lastRuns = sig;
      picker.replaceChildren(el("option", { value: "" }, "Latest run"), ...runs.map((r) => el("option", { value: r.id, selected: chosen === r.id },
        `${when(r.started_at)} · ${STATE[r.state] || r.state} · ${r.summary?.gaps ?? 0} gaps · ${String(r.commit || "").slice(0, 7)} ${r.branch || ""}`)));
    }

    async function load() {
      clearTimeout(timer);
      if (!box.isConnected && data) return; // the tab was left: stop asking
      try {
        const [runs, one] = await Promise.all([post(token, "listBomTestRuns", {}), post(token, "getBomTestRun", chosen ? { run_id: chosen } : {})]);
        fillPicker(runs.runs || []);
        data = one; render();
      } catch (ex) { if (!data) body.replaceChildren(el("p", { class: "error" }, ex.message)); }
      timer = setTimeout(load, data?.run?.state === "running" ? LIVE_MS : IDLE_MS);
    }

    box.append(
      el("div", { style: "display:flex;flex-wrap:wrap;gap:0.75rem;align-items:center;justify-content:space-between" }, [
        el("h1", { class: "var-title", style: "margin:0" }, "Test agent"),
        el("span", { style: "display:flex;flex-wrap:wrap;gap:0.5rem;align-items:center" }, [picker, copy, ...AGENTS.map(([label, file, main]) => el("a", { class: `btn btn-sm${main ? " btn-primary" : ""}`, href: ACTIONS + file, target: "_blank", rel: "noopener" }, label))]),
      ]),
      status, body,
    );
    setTimeout(load, 0);
    return box;
  }

  window.PortalBomTest = { view };
})();
