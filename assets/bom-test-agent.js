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
  const AGENTS = [["Start a test run", "bom-test-agent.yml", true, "test", "Test run"], ["Start a fix run", "bom-fix-agent.yml", false, "fix", "Fix run"], ["Start a review", "bom-review-agent.yml", false, "review", "Review"]];
  // With the server's GitHub token (bomAgentRuns answers configured) a button starts the run itself and shows it running.
  // Without it, or for someone who may not start, it opens the workflow on GitHub as before.
  const AGENTS_MS = 20000; const AGENTS_FAST_MS = 4000; const STARTING_MS = 90000;
  // What one button is: { kind: "link" | "start" | "running" | "starting", label, href }
  function agentButton([label, file, , name, noun], st, startedAt, now = Date.now()) {
    const a = st && st.configured && st.agents ? st.agents[name] : null;
    if (a && a.running) return { kind: "running", label: `${noun} running`, href: a.url || ACTIONS + file };
    if (st && st.configured && startedAt && now - startedAt < STARTING_MS) return { kind: "starting", label: `${noun} starting`, href: ACTIONS + file };
    if (st && st.configured && st.can_start) return { kind: "start", label, href: null };
    return { kind: "link", label, href: ACTIONS + file };
  }
  // Runs start only by hand (Matte, 2026-12-09), so the list can be older than main. The page asks GitHub (the repository
  // is public, no token) what changed on main since the run's commit and which pull requests are still open.
  const GITHUB = "https://api.github.com/repos/rushroomvalcyra/rushroom-compliance-portal";
  const TESTED_PATHS = /^(supabase\/migrations\/|supabase\/functions\/|tools\/bom-test-agent\/)/; // what the test agent tests
  const GITHUB_MS = 5 * 60 * 1000; // ask again at most this often (60 anonymous calls an hour per address)
  const pullNumber = (url) => Number((String(url || "").match(/\/pull\/(\d+)/) || [])[1] || 0);
  // { changed: main has tested files the run's commit lacks, open: Set of open pull numbers }; null = GitHub did not answer.
  async function githubState(commit, fetcher = window.fetch.bind(window)) {
    const get = async (path) => { const r = await fetcher(GITHUB + path, { headers: { Accept: "application/vnd.github+json" } }); if (!r.ok) throw new Error(String(r.status)); return r.json(); };
    const [cmp, pulls] = await Promise.all([commit ? get(`/compare/${commit}...main`) : null, get("/pulls?state=open&per_page=100")]);
    return { changed: !!cmp && (cmp.files || []).some((f) => TESTED_PATHS.test(f.filename)), open: new Set(pulls.map((p) => p.number)) };
  }
  // A pull request that is closed or merged no longer waits for anyone. Without GitHub's answer nothing is dropped.
  const stillOpen = (list, gh) => (gh ? list.filter((c) => { const n = pullNumber(c.pull_url); return !n || gh.open.has(n); }) : list);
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

  // Where a finding's fix stands: Found, Fix, Review, Merged, Deployed. One step is where it waits or stopped, with the reason.
  // States: done (green), wait (amber: someone's turn), stop (red: it ended here), todo (grey).
  const STEPS = ["Found", "Fix", "Review", "Merged", "Deployed"];
  const STEP_COLOUR = { done: "var(--success,#2e7d32)", wait: "var(--warning,#b26a00)", stop: "var(--danger,#c0392b)", todo: "var(--border,#cbd5e1)" };
  function trackView(t, gh) {
    const s = ["done", "todo", "todo", "todo", "todo"]; let note = "No fix tried"; let link = null;
    const set = (i, state, text) => { s[i] = state; note = text; };
    const f = (t && t.fix) || { state: "none" }; const r = (t && t.review) || { state: "none", reasons: [] };
    const why = (list) => (list && list.length ? `: ${list[0]}${list.length > 1 ? ` (+${list.length - 1})` : ""}` : "");
    if (f.state === "data") set(1, "stop", "Live data: a person decides");
    else if (f.state === "recipe") set(1, "stop", "The test recipe stopped: a person repairs it");
    else if (f.state === "working") set(1, "wait", `The fix agent is working${f.round ? `, round ${f.round}` : ""}`);
    else if (f.state === "failed") set(1, "stop", `The fix agent gave up${f.why ? `: ${f.why}` : ""}`);
    else if (f.state === "done") {
      s[1] = "done"; link = f.pull_url; const n = pullNumber(f.pull_url);
      if (t.merged) { s[2] = "done"; s[3] = "done"; if (t.deployed) set(4, "done", "Deployed: the next test run closes it"); else set(4, "wait", "Merged, not deployed"); }
      else if (r.state === "rejected") set(2, "stop", `Rejected by the review agent${why(r.reasons)}`);
      else if (gh && n && !gh.open.has(n)) set(2, "stop", "The fix pull request was closed");
      else if (r.state === "needs_matte") set(2, "wait", `Yours to decide${why(r.reasons)}`);
      else if (r.state === "approved") { s[2] = "done"; set(3, "wait", "Approved by the review agent, not merged"); }
      else set(2, "wait", "Fix waits for a review");
    }
    return { steps: STEPS.map((label, i) => ({ label, state: s[i] })), note, link };
  }
  // What closes a finding, and whose move it is (Matte 2026-12-09: "it cannot just stale at some review").
  // { who, text, act }: act is { agent } (a start button), { href } (a pull request), { tab } (a Product BOM tab) or null.
  const DATA_NEXT = {
    "data:keys:missing_or_inactive_mapping": ["Map the keys or mark them storefront only", "VALCYRA Studio BOM Link"],
    "data:keys:missing_variant": ["Create the missing variants", "Variants"],
    "data:check:variant_drift": ["Match the generic in the BOM check", "VALCYRA Studio BOM Link"],
    "data:check:identical": ["Merge them in the BOM check", "VALCYRA Studio BOM Link"],
  };
  function nextAction(g, gh) {
    const t = (g && g.track) || {}; const f = t.fix || { state: "none" }; const r = t.review || { state: "none" };
    const you = (text, act = null) => ({ who: "You", text, act }); const agent = (name) => ({ who: "Agent", text: "", act: { agent: name } });
    if (f.state === "data") { const d = DATA_NEXT[g.id]; return d ? you(d[0], { tab: d[1] }) : you("Repair the rows in the Gateway"); }
    if (f.state === "recipe") return { who: "Developer", text: "Repair the test recipe", act: null };
    if (f.state === "working") return null;
    if (f.state === "failed") return { who: "Developer", text: "Repair by hand: the fix agent gave up", act: null };
    if (f.state !== "done") return g.group === "Fresh database" ? you("Decide: a seed migration, or drop the check") : agent("fix");
    const n = pullNumber(f.pull_url); const closed = !!(gh && n && !gh.open.has(n));
    if (t.merged) return t.deployed ? agent("test") : you("Deploy, then mark as deployed");
    if (closed) return agent("fix");
    if (r.state === "rejected") return you(`Close #${n}, then start a fix run`, { href: f.pull_url });
    if (r.state === "needs_matte") return you(`Decide on #${n}`, { href: f.pull_url });
    if (r.state === "approved") return you(`Merge #${n}`, { href: f.pull_url });
    return agent("review");
  }
  function trackEl(t, gh) {
    const v = trackView(t, gh); const at = v.steps.map((x) => x.state).lastIndexOf("stop") > -1 ? v.steps.findIndex((x) => x.state === "stop") : v.steps.findIndex((x) => x.state === "wait");
    const colour = at > -1 ? STEP_COLOUR[v.steps[at].state] : "var(--text-muted,#64748b)";
    return el("div", { style: "margin-top:0.45rem" }, [
      el("div", { style: "display:flex;align-items:center;gap:0.3rem;font-size:0.6875rem;flex-wrap:wrap" }, v.steps.flatMap((x, i) => [
        i ? el("span", { style: `width:1.1rem;height:2px;background:${x.state === "todo" ? STEP_COLOUR.todo : STEP_COLOUR.done}` }) : null,
        el("span", { style: `display:inline-flex;align-items:center;gap:0.25rem;font-weight:${x.state === "todo" ? 400 : 700};color:${x.state === "todo" ? "var(--text-muted,#64748b)" : STEP_COLOUR[x.state]}` }, [
          el("span", { style: `width:0.6rem;height:0.6rem;border-radius:50%;border:2px solid ${STEP_COLOUR[x.state]};background:${x.state === "todo" ? "transparent" : STEP_COLOUR[x.state]}` }), x.label]),
      ])),
      el("div", { style: `font-size:0.8125rem;margin-top:0.2rem;color:${colour};overflow-wrap:anywhere` }, [longText(v.note), v.link ? el("a", { href: v.link, target: "_blank", rel: "noopener", style: "margin-left:0.5rem" }, `#${pullNumber(v.link)}`) : null]),
    ]);
  }

  function gapCard(g, colour, gh, nextEl) {
    const line = (label, value) => el("div", { style: "display:grid;grid-template-columns:5.5rem 1fr;gap:0.5rem;font-size:0.8125rem;margin-top:0.2rem" }, [el("span", { style: MUTED }, label), el("span", { style: "overflow-wrap:anywhere" }, [value])]);
    const where = [g.group, g.scenario, g.action].filter(Boolean).join(" · ");
    return el("div", { style: `border-left:3px solid ${colour === "inherit" ? "var(--border,#e2e8f0)" : colour};padding:0.55rem 0.75rem;margin:0 0 0.6rem;background:var(--surface,transparent)` }, [
      el("div", { style: "font-weight:600;font-size:0.875rem" }, [g.title, g.is_new ? el("span", { style: "margin-left:0.5rem;font-size:0.6875rem;font-weight:700;color:var(--danger,#c0392b)" }, "NEW") : null]),
      el("div", { style: MUTED + ";font-size:0.75rem" }, where),
      line("Expected", longText(g.expected)),
      line("Actual", longText(g.actual)),
      g.fix ? line("Fix", longText(g.fix)) : null,
      g.source ? line("Rule from", el("span", { style: MUTED }, g.source)) : null,
      g.track ? trackEl(g.track, gh) : null,
      g.track && nextEl ? nextEl(g) : null,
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
    let gh = null; let ghFor = ""; let ghAt = 0;

    // The three agents' buttons.
    let agents = null; const startedAt = {}; let agentTimer = null;
    const agentBar = el("span", { style: "display:flex;flex-wrap:wrap;gap:0.5rem;align-items:center" });
    const agentMsg = el("span", { class: "error", style: "font-size:0.8125rem" });
    function agentEl(agent) {
      const b = agentButton(agent, agents, startedAt[agent[3]]); const cls = `btn btn-sm${agent[2] && b.kind !== "running" && b.kind !== "starting" ? " btn-primary" : ""}`;
      if (b.kind === "start") return el("button", { class: cls, type: "button", onclick: () => startAgent(agent) }, b.label);
      const live = b.kind === "running" || b.kind === "starting";
      return el("a", { class: cls, href: b.href, target: "_blank", rel: "noopener", style: live ? "color:var(--warning,#b26a00);font-weight:700" : "" }, live ? `● ${b.label}` : b.label);
    }
    function drawAgents() { agentBar.replaceChildren(...AGENTS.map(agentEl), agentMsg); if (data && data.run) render(); }
    // The finding's next move: the agent's own button, the pull request, or the Product BOM tab that repairs the rows.
    function nextEl(g) {
      const nx = nextAction(g, gh); if (!nx) return null; const a = nx.act;
      const btn = !a ? null : a.agent ? agentEl(AGENTS.find((x) => x[3] === a.agent).map((v, i) => (i === 2 ? false : v)))
        : a.href ? el("a", { class: "btn btn-sm", href: a.href, target: "_blank", rel: "noopener" }, "Open")
        : el("button", { class: "btn btn-sm", type: "button", onclick: () => { const b = [...document.querySelectorAll("button.subtab")].find((x) => x.textContent.trim() === a.tab); if (b) b.click(); } }, `Open ${a.tab}`);
      return el("div", { style: "display:flex;flex-wrap:wrap;gap:0.5rem;align-items:center;margin-top:0.4rem;font-size:0.8125rem" }, [
        el("span", { style: "font-weight:700" }, `Next: ${nx.who}`), nx.text ? el("span", {}, nx.text) : null, btn]);
    }
    async function startAgent(agent) {
      agentMsg.textContent = ""; startedAt[agent[3]] = Date.now(); drawAgents();
      try { await post(token, "startBomAgent", { agent: agent[3] }); }
      catch (ex) { delete startedAt[agent[3]]; agentMsg.textContent = ex.message; }
      loadAgents();
    }
    async function loadAgents() {
      clearTimeout(agentTimer);
      if (!box.isConnected && agents) return;
      try { agents = await post(token, "bomAgentRuns", {}); } catch { agents = agents || { configured: false }; } // an older server: links, as before
      for (const [, , , name] of AGENTS) if (agents.agents?.[name]?.running) delete startedAt[name];
      drawAgents();
      if (!agents.configured) return; // nothing to follow
      const busy = AGENTS.some(([, , , name]) => agents.agents?.[name]?.running || (startedAt[name] && Date.now() - startedAt[name] < STARTING_MS));
      agentTimer = setTimeout(loadAgents, busy ? AGENTS_FAST_MS : AGENTS_MS);
    }
    drawAgents();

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
      // Main has moved since the latest run: the list below may hold what is already fixed, and miss what is new.
      if (!chosen && r.state !== "running" && gh?.changed) {
        parts.push(el("div", { role: "alert", style: "display:flex;gap:1rem;align-items:center;padding:0.5rem 0.75rem;margin:0 0 0.75rem;border-left:3px solid var(--warning,#b7791f);font-size:0.875rem;font-weight:600" }, [
          el("span", { style: "flex:1" }, "Main has changed since this run"),
          
        ]));
      }
      // The fix agent (docs/BOM_FIX_AGENT.md): only what waits for someone.
      const fx = data.fix && { ...data.fix, review: stillOpen(data.fix.review, gh) }; const row = "display:flex;gap:1rem;align-items:baseline;padding:0.4rem 0;border-bottom:1px solid var(--border,#e2e8f0);font-size:0.875rem";
      if (fx && (fx.review.length || fx.needs_person.length || fx.working.length)) {
        parts.push(el("h3", { style: "margin:0.5rem 0 0.25rem;font-size:0.9375rem" }, "Fix agent"));
        parts.push(el("div", {}, [
          ...fx.working.map((c) => el("div", { style: row }, [el("span", { style: "flex:1" }, c.title), el("span", { style: MUTED }, `${c.status === "judging" ? "Test agent is checking" : "Repairing"}, round ${c.round}`)])),
          ...fx.review.map((c) => el("div", { style: row }, [el("span", { style: "flex:1;font-weight:600" }, c.title), el("a", { class: "btn btn-sm", href: c.pull_url, target: "_blank", rel: "noopener" }, "Review the fix")])),
          ...fx.needs_person.map((c) => el("div", { style: row }, [el("span", { style: "flex:1;font-weight:600;color:var(--danger,#c0392b)" }, c.title), el("span", { style: "flex:2" }, longText(`Not repaired: ${c.why || ""}`))])),
        ]));
      }
      // The review agent (docs/BOM_REVIEW_AGENT.md): a pull request it left to a person, and merges that are not deployed.
      const rv = data.review && { ...data.review, decide: stillOpen(data.review.decide, gh) };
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
        parts.push(el("div", {}, list.map((g) => gapCard(g, colour, gh, nextEl))));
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
        const commit = String(one?.run?.commit || "");
        if (commit !== ghFor || Date.now() - ghAt > GITHUB_MS) {
          ghFor = commit; ghAt = Date.now();
          try { gh = await githubState(commit); } catch { gh = null; } // no answer: no banner, nothing dropped
          render();
        }
      } catch (ex) { if (!data) body.replaceChildren(el("p", { class: "error" }, ex.message)); }
      timer = setTimeout(load, data?.run?.state === "running" ? LIVE_MS : IDLE_MS);
    }

    box.append(
      el("div", { style: "display:flex;flex-wrap:wrap;gap:0.75rem;align-items:center;justify-content:space-between" }, [
        el("h1", { class: "var-title", style: "margin:0" }, "Test agent"),
        el("span", { style: "display:flex;flex-wrap:wrap;gap:0.5rem;align-items:center" }, [picker, copy, agentBar]),
      ]),
      status, body,
    );
    setTimeout(load, 0); setTimeout(loadAgents, 0);
    return box;
  }

  window.PortalBomTest = { view, githubState, stillOpen, trackView, agentButton, nextAction };
})();
