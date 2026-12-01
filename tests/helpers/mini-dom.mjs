// Test helper: a very small stand-in for the browser's DOM, enough to RUN the
// Drawing Templates block of assets/app.js under node (the page builds its
// nodes with el(), reads class selectors and listens for clicks). Used by
// tests/drawing-templates-phase6-page.test.mjs. Not a browser: no layout, no
// CSS, no events that bubble; selectors are `.class`, `tag`, `tag.class` and
// descendant chains of those.

export function makeDom() {
  const doc = { activeElement: null, addEventListener() {}, removeEventListener() {} };

  class Text {
    constructor(data) { this.nodeType = 3; this.data = String(data); this.parentNode = null; }
    get textContent() { return this.data; }
    get isConnected() { return !!this.parentNode && this.parentNode.isConnected; }
    remove() { if (this.parentNode) this.parentNode._drop(this); }
  }

  class Element {
    constructor(tag) {
      this.nodeType = 1; this.tagName = String(tag).toUpperCase(); this.childNodes = []; this.parentNode = null;
      this.attrs = {}; this.listeners = {}; this.style = {}; this.dataset = {};
      this.disabled = false; this.checked = false; this._value = "";
      const self = this;
      this.classList = {
        list: () => String(self.attrs.class || "").split(/\s+/).filter(Boolean),
        contains: (c) => self.classList.list().includes(c),
        add: (...cs) => { self.attrs.class = [...new Set([...self.classList.list(), ...cs])].join(" "); },
        remove: (...cs) => { self.attrs.class = self.classList.list().filter((c) => !cs.includes(c)).join(" "); },
        toggle: (c, force) => {
          const on = force === undefined ? !self.classList.contains(c) : !!force;
          if (on) self.classList.add(c); else self.classList.remove(c);
          return on;
        },
      };
    }
    get className() { return this.attrs.class || ""; }
    set className(v) { this.attrs.class = String(v); }
    get value() { return this._value; }
    set value(v) { this._value = String(v); }
    setAttribute(k, v) {
      this.attrs[k] = String(v);
      if (k === "disabled") this.disabled = true;
      else if (k === "checked") this.checked = true;
      else if (k === "value") this._value = String(v);
      else if (k.startsWith("data-")) this.dataset[k.slice(5)] = String(v);
    }
    getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
    removeAttribute(k) { delete this.attrs[k]; if (k === "disabled") this.disabled = false; }
    get title() { return this.attrs.title || ""; }
    addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
    removeEventListener(type, fn) { this.listeners[type] = (this.listeners[type] || []).filter((f) => f !== fn); }
    /** Fire an event at this node: its listeners and its on<type> property (no bubbling). */
    fire(type, extra = {}) {
      const ev = { type, target: this, currentTarget: this, key: extra.key, stopPropagation() {}, preventDefault() {}, dataTransfer: {}, ...extra };
      const out = [];
      for (const fn of this.listeners[type] || []) out.push(fn(ev));
      if (typeof this[`on${type}`] === "function") out.push(this[`on${type}`](ev));
      return Promise.all(out);
    }
    /** A user's click: nothing happens on a disabled control. */
    click() { return this.disabled ? Promise.resolve([]) : this.fire("click"); }
    _drop(n) { const i = this.childNodes.indexOf(n); if (i >= 0) this.childNodes.splice(i, 1); n.parentNode = null; }
    _take(n) {
      const node = typeof n === "string" || typeof n === "number" ? new Text(n) : n;
      if (node.parentNode) node.parentNode._drop(node);
      node.parentNode = this;
      return node;
    }
    appendChild(n) { const node = this._take(n); this.childNodes.push(node); return node; }
    append(...ns) { for (const n of ns) if (n != null) this.appendChild(n); }
    insertBefore(n, ref) {
      const node = this._take(n);
      const i = ref ? this.childNodes.indexOf(ref) : -1;
      if (i < 0) this.childNodes.push(node); else this.childNodes.splice(i, 0, node);
      return node;
    }
    replaceChildren(...ns) {
      for (const c of this.childNodes.slice()) c.parentNode = null;
      this.childNodes = [];
      this.append(...ns);
    }
    remove() { if (this.parentNode) this.parentNode._drop(this); }
    replaceWith(n) {
      const p = this.parentNode;
      if (!p) return;
      const i = p.childNodes.indexOf(this);
      const node = p._take(n);
      p.childNodes.splice(p.childNodes.indexOf(this), 1, node);
      this.parentNode = null;
      void i;
    }
    after(n) {
      const p = this.parentNode;
      if (!p) return;
      const node = p._take(n);
      p.childNodes.splice(p.childNodes.indexOf(this) + 1, 0, node);
    }
    get firstChild() { return this.childNodes[0] || null; }
    get children() { return this.childNodes.filter((c) => c.nodeType === 1); }
    get parentElement() { return this.parentNode; }
    get isConnected() { return this === doc.body || (!!this.parentNode && this.parentNode.isConnected); }
    contains(n) { for (let x = n; x; x = x.parentNode) if (x === this) return true; return false; }
    get textContent() { return this.childNodes.map((c) => c.textContent).join(""); }
    set textContent(v) { this.replaceChildren(String(v)); }
    _is(one) {
      const m = /^([a-z0-9]*)((?:\.[\w-]+)*)$/i.exec(one);
      if (!m) throw new Error(`mini-dom: selector ${one}`);
      if (m[1] && m[1].toUpperCase() !== this.tagName) return false;
      return m[2].split(".").filter(Boolean).every((c) => this.classList.contains(c));
    }
    /** `.class`, `tag`, `tag.class`, a descendant chain of those ("tbody tr"), and a comma list. */
    matches(sel) {
      return String(sel).split(",").some((one) => {
        const chain = one.trim().split(/\s+/);
        if (!this._is(chain.pop())) return false;
        let at = this.parentNode;
        for (let i = chain.length - 1; i >= 0; i--) {
          while (at && !(at.nodeType === 1 && at._is(chain[i]))) at = at.parentNode;
          if (!at) return false;
          at = at.parentNode;
        }
        return true;
      });
    }
    querySelectorAll(sel) {
      const out = [];
      const walk = (n) => { for (const c of n.children) { if (c.matches(sel)) out.push(c); walk(c); } };
      walk(this);
      return out;
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
    closest(sel) { for (let x = this; x; x = x.parentNode) if (x.nodeType === 1 && x.matches(sel)) return x; return null; }
    focus() { doc.activeElement = this; }
    setSelectionRange() {}
  }

  doc.createElement = (tag) => new Element(tag);
  doc.createTextNode = (t) => new Text(t);
  doc.body = new Element("body");

  /** The text a reader would see, one space between nodes: what the assertions read. */
  const text = (n) => {
    if (!n) return "";
    if (n.nodeType === 3) return n.data;
    if (n.style && n.style.display === "none") return "";
    return n.childNodes.map(text).filter((t) => t !== "").join(" ").replace(/\s+/g, " ").trim();
  };
  /** Every element under `root` matching the selector whose own text is exactly `label`. */
  const find = (root, sel, label) => root.querySelectorAll(sel).filter((n) => label === undefined || text(n) === label);
  return { document: doc, Element, Text, text, find };
}

/** Timers the test turns by hand: the page's polls never run on their own. */
export function makeTimers() {
  let seq = 0;
  const pending = new Map();
  return {
    setTimeout: (fn, ms) => { pending.set(++seq, { fn, ms: Number(ms) || 0 }); return seq; },
    clearTimeout: (id) => { pending.delete(id); },
    /** Run what is waiting now (not what those callbacks schedule). → how many ran. */
    async turn(maxMs = Infinity) {
      const due = [...pending].filter(([, t]) => t.ms <= maxMs);
      for (const [id] of due) pending.delete(id);
      for (const [, t] of due) await t.fn();
      return due.length;
    },
    get size() { return pending.size; },
  };
}
