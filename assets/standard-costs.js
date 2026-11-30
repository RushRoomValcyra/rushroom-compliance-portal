/* Rushroom AB — Engineering & Compliance Platform: standard cost of delivery and installation
 *
 *   PortalCost.openStandardCosts(token)   the dated versions, and a new one from a later date
 *
 * Order Operations' item 0077. The platform owner only (portal-api refuses
 * anyone else). A version is never edited: one from a later date replaces it from that
 * date. Loaded on index.html only — never on supplier.html.
 */
(() => {
  const CUR = ["SEK", "EUR", "USD", "PLN"];
  const post = (token, action, body) => window.PortalAPI.post(token, action, body);
  // Tomorrow in Stockholm: a version starts on a later day than today there (portal-api checks it).
  const tomorrow = () => {
    const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Stockholm", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
    const n = (type) => Number(parts.find((p) => p.type === type).value);
    return new Date(Date.UTC(n("year"), n("month") - 1, n("day") + 1)).toISOString().slice(0, 10);
  };

  function el(tag, attrs = {}, kids = []) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null) continue;
      if (k === "class") n.className = v;
      else if (k.startsWith("on") && typeof v === "function") n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v);
    }
    for (const c of [].concat(kids)) { if (c != null) n.appendChild(typeof c === "object" ? c : document.createTextNode(String(c))); }
    return n;
  }
  const MUTED = "color:var(--muted,#8b93a1)";
  const ROW = "display:grid;grid-template-columns:6.5rem 3.5rem 1fr 1fr 1fr 1fr 1fr 4.5rem;gap:0.5rem;align-items:center;padding:0.35rem 0.6rem;border-bottom:1px solid var(--border,#e2e8f0);font-size:0.8125rem";
  const money = (minor) => (minor / 100).toLocaleString("sv-SE", { maximumFractionDigits: 2 });
  const labelled = (text, input) => el("label", { style: "display:flex;flex-direction:column;gap:0.2rem;font-size:0.75rem;font-weight:600;color:var(--muted,#8b93a1)" }, [text, input]);
  const num = (value, label, step) => el("input", { class: "up-text", type: "number", min: "0", step, value, "aria-label": label, style: "width:6.5rem" });

  /** The version in force today per currency: the latest on or before today. */
  function inForceIds(versions, today) {
    const ids = new Map();
    for (const v of versions) if (v.valid_from <= today) ids.set(v.currency, v.id);
    return new Set(ids.values());
  }

  async function openStandardCosts(token) {
    const overlay = el("div", { "data-modal-overlay": "", class: "modal-scrim" });
    const list = el("div", { style: "max-height:50vh;overflow-y:auto;border:1px solid var(--border,#e2e8f0);border-radius:6px" });
    const err = el("div", { role: "alert", style: "color:#e05454;font-size:0.8125rem;min-height:1rem" });
    const close = () => { overlay.remove(); document.removeEventListener("keydown", onKey); };
    const onKey = (ev) => { if (ev.key === "Escape") close(); };

    const date = el("input", { class: "up-text", type: "date", value: tomorrow(), "aria-label": "From" });
    const cur = el("select", { class: "up-text", "aria-label": "Currency" }, CUR.map((c) => el("option", { value: c }, c)));
    const rate = num("700", "Rate per installer-hour", "any");
    const installers = num("2", "Installers per team", "1");
    const hours = num("8", "Hours per team-day", "0.25");
    const installations = num("2", "Installations per team-day", "1");
    const add = el("button", { class: "btn btn-sm btn-primary", type: "button" }, "Add version");

    const header = el("div", { style: `${ROW};font-weight:700;font-size:0.6875rem;text-transform:uppercase;letter-spacing:.04em;${MUTED}` },
      ["From", "Cur.", "Rate / hour", "Installers", "Hours / day", "Jobs / day", "Per order", ""].map((t) => el("span", {}, t)));

    function paintList({ versions, today }) {
      const live = inForceIds(versions, today);
      const rows = [...versions].reverse().map((v) => el("div", { style: ROW }, [
        el("span", {}, v.valid_from), el("strong", {}, v.currency),
        el("span", {}, money(v.installer_hourly_rate_minor)), el("span", {}, String(v.installers_per_team)),
        el("span", {}, String(v.team_day_hours)), el("span", {}, String(v.installations_per_team_day)),
        el("strong", {}, money(v.delivery_installation_per_order_minor)),
        el("span", { style: `font-size:0.75rem;${MUTED}` }, live.has(v.id) ? "In force" : v.valid_from > today ? "Next" : ""),
      ]));
      list.replaceChildren(header, ...(rows.length ? rows : [el("div", { style: `padding:0.6rem;font-size:0.8125rem;${MUTED}` }, "No versions")]));
    }
    async function paint() {
      list.replaceChildren(el("div", { class: "loading", style: "padding:0.6rem" }, "Loading…"));
      try { paintList(await post(token, "listStandardCostVersions", {})); }
      catch (ex) { list.replaceChildren(el("div", { class: "error" }, ex.message)); }
    }
    add.onclick = async () => {
      err.textContent = ""; add.disabled = true;
      try {
        paintList(await post(token, "addStandardCostVersion", {
          currency: cur.value, valid_from: date.value,
          installer_hourly_rate_minor: Math.round(Number(rate.value) * 100),
          installers_per_team: Number(installers.value), team_day_hours: Number(hours.value),
          installations_per_team_day: Number(installations.value),
        }));
      } catch (ex) { err.textContent = ex.message; }
      add.disabled = false;
    };

    overlay.append(el("div", { role: "dialog", "aria-modal": "true", "aria-label": "Standard costs", style: "background:var(--bg,#fff);border:1px solid var(--border,#e2e8f0);border-radius:10px;padding:1.1rem 1.25rem;width:min(760px,96vw);display:flex;flex-direction:column;gap:0.6rem" }, [
      el("div", { style: "display:flex;align-items:center" }, [el("strong", { style: "flex:1;font-size:1rem" }, "Standard costs: delivery and installation"), el("button", { class: "btn btn-xs", type: "button", onclick: close }, "✕")]),
      el("div", { style: "display:flex;gap:0.5rem;flex-wrap:wrap;align-items:flex-end" }, [
        labelled("From", date), labelled("Currency", cur), labelled("Rate per installer-hour", rate),
        labelled("Installers per team", installers), labelled("Hours per team-day", hours),
        labelled("Installations per team-day", installations), add,
      ]),
      err, list,
    ]));
    overlay.addEventListener("click", (ev) => { if (ev.target === overlay) close(); });
    document.addEventListener("keydown", onKey);
    document.body.append(overlay);
    paint();
  }

  window.PortalCost = Object.assign(window.PortalCost || {}, { openStandardCosts });
})();
