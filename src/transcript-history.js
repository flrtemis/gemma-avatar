/**
 * Conversation transcript history — a bounded, local-only record of what was
 * said. Two layers of honesty:
 *
 *   1. Session scrollback is always on: entries live in memory for as long
 *      as the page is open. Reloading starts a fresh record.
 *   2. Persistence across reloads is opt-in (the "Keep across reloads"
 *      checkbox). Nothing is written to storage until the user asks for it,
 *      and Clear erases both memory and storage.
 *
 * Entries never leave the browser from here: no fetch, no beacon, no sync.
 * The only way out is an explicit Copy. Text is bounded (per entry and in
 * total) so localStorage can never bloat or fail mid-conversation.
 *
 * The module is DOM-free at its core (pure logic + injectable storage) so
 * tests can run it headlessly; `mountTranscriptPanel` wires it to the panel
 * markup in index.html.
 */

/** Storage key for the opt-in persisted record. */
export const HISTORY_STORAGE_KEY = "avatar.transcriptHistory";

/** Hard bounds — oldest entries drop first when a bound is hit. */
export const HISTORY_LIMITS = Object.freeze({
  maxEntries: 200,
  maxCharsPerEntry: 1500,
  maxTotalChars: 120000,
  // Identical text arriving within this window is treated as a re-emission
  // of one utterance (speculative transcripts can repeat under the same
  // item id), not as a person genuinely saying the same thing twice — a
  // real repeat arrives later than this.
  replayWindowMs: 750,
});

const ROLES = new Set(["user", "assistant"]);

/** @param {unknown} value @returns {value is {role: string, text: string, at: number}} */
function validEntry(value) {
  return Boolean(
    value &&
      typeof value === "object" &&
      ROLES.has(/** @type {any} */ (value).role) &&
      typeof /** @type {any} */ (value).text === "string" &&
      /** @type {any} */ (value).text.trim() &&
      Number.isFinite(/** @type {any} */ (value).at),
  );
}

export class TranscriptHistory {
  /**
   * @param {{ getItem(k: string): string | null, setItem(k: string, v: string): void, removeItem(k: string): void } | null} [storage]
   *   localStorage (or a stub in tests). Null disables persistence entirely.
   * @param {{ now?: () => number }} [options] now — clock override for tests.
   */
  constructor(storage = null, options = {}) {
    this.storage = storage;
    this.now = options.now ?? Date.now;
    /** @type {{ role: "user" | "assistant", text: string, at: number }[]} */
    this.entries = [];
    /** True only once the user has opted into cross-reload storage. */
    this.persist = false;
    /** @type {Set<(history: TranscriptHistory) => void>} */
    this.#subscribers = new Set();
  }

  #subscribers;

  /**
   * Rehydrate an opt-in persisted record. A record written while persistence
   * was off can never appear here (the key is removed on opt-out/clear), and
   * corrupt or over-bound data is dropped rather than trusted.
   * @returns {boolean} true if a non-empty record was restored
   */
  hydrate() {
    if (!this.storage) return false;
    let raw = null;
    try {
      raw = this.storage.getItem(HISTORY_STORAGE_KEY);
    } catch {
      return false;
    }
    if (!raw) return false;
    let data = null;
    try {
      data = JSON.parse(raw);
    } catch {
      return false;
    }
    if (!data || data.persist !== true || !Array.isArray(data.entries)) return false;
    const restored = data.entries.filter(validEntry).map((e) => ({
      role: /** @type {"user" | "assistant"} */ (e.role),
      text: String(e.text).slice(0, HISTORY_LIMITS.maxCharsPerEntry),
      at: Number(e.at),
    }));
    if (!restored.length) return false;
    this.entries = restored;
    this.persist = true;
    this.#enforceBounds();
    this.#notify();
    return this.entries.length > 0;
  }

  /**
   * Append one utterance. Empty/unknown roles are rejected, and identical
   * text repeated within the replay window is treated as one utterance
   * re-emitted (speculative transcripts can repeat) — a genuine repeat
   * later than the window is always kept.
   * @param {"user" | "assistant"} role
   * @param {string} text
   * @returns {boolean} whether an entry was recorded
   */
  append(role, text) {
    if (!ROLES.has(role)) return false;
    const clean = String(text ?? "").trim().slice(0, HISTORY_LIMITS.maxCharsPerEntry);
    if (!clean) return false;
    const at = this.now();
    const last = this.entries[this.entries.length - 1];
    if (
      last &&
      last.role === role &&
      last.text === clean &&
      at - last.at < HISTORY_LIMITS.replayWindowMs
    ) {
      return false;
    }
    this.entries.push({ role, text: clean, at });
    this.#enforceBounds();
    this.#save();
    this.#notify();
    return true;
  }

  /**
   * Opt in/out of cross-reload storage. Off (the default) also removes any
   * previously stored record — opting out is forgetting.
   * @param {boolean} on
   */
  setPersist(on) {
    this.persist = Boolean(on);
    if (this.persist) this.#save();
    else this.#removeStored();
  }

  /** Erase everything: memory plus any stored record. */
  clear() {
    this.entries = [];
    this.#removeStored();
    this.#notify();
  }

  /** @returns {ReadonlyArray<{ role: "user" | "assistant", text: string, at: number }>} copies */
  list() {
    return this.entries.map((e) => ({ ...e }));
  }

  /**
   * Plain-text export for the Copy button — a readable, timestamped log.
   * @returns {string}
   */
  toPlainText() {
    return this.entries
      .map((e) => {
        const time = new Date(e.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
        const who = e.role === "user" ? "You" : "Gemma";
        return `[${time}] ${who}: ${e.text}`;
      })
      .join("\n");
  }

  /** Bounded, text-free summary for diagnostics/tests. */
  summary() {
    let chars = 0;
    for (const e of this.entries) chars += e.text.length;
    return { count: this.entries.length, chars, persist: this.persist };
  }

  /**
   * Watch for changes (the panel re-renders on notify).
   * @param {(history: TranscriptHistory) => void} fn
   * @returns {() => void} unsubscribe
   */
  subscribe(fn) {
    this.#subscribers.add(fn);
    return () => this.#subscribers.delete(fn);
  }

  #notify() {
    for (const fn of this.#subscribers) {
      try {
        fn(this);
      } catch (err) {
        console.error("[transcript] subscriber failed", err);
      }
    }
  }

  /** Drop oldest entries until every bound holds. */
  #enforceBounds() {
    while (this.entries.length > HISTORY_LIMITS.maxEntries) this.entries.shift();
    let chars = 0;
    for (const e of this.entries) chars += e.text.length;
    while (chars > HISTORY_LIMITS.maxTotalChars && this.entries.length > 1) {
      chars -= this.entries.shift().text.length;
    }
  }

  /** Write the record — only ever called while persist is on. */
  #save() {
    if (!this.storage || !this.persist) return;
    try {
      this.storage.setItem(
        HISTORY_STORAGE_KEY,
        JSON.stringify({ v: 1, persist: true, entries: this.entries }),
      );
    } catch {
      // Quota/serialization failure: keep the in-session record, lose only
      // the cross-reload copy. Never interrupt the conversation for storage.
    }
  }

  #removeStored() {
    if (!this.storage) return;
    try {
      this.storage.removeItem(HISTORY_STORAGE_KEY);
    } catch {
      // ignore — nothing sensitive is left behind by a failed remove
    }
  }
}

/**
 * Wire the #transcript-panel markup (index.html) to a TranscriptHistory.
 * Mirrors mountGestureControls: owns the panel's DOM, reports notable
 * actions, never touches the network.
 *
 * @param {{
 *   root: HTMLElement | null,
 *   toggle: HTMLElement | null,
 *   history: TranscriptHistory,
 *   report?: (tag: string, data?: Record<string, unknown>) => void,
 * }} params
 * @returns {{ render: () => void, open: () => void, close: () => void, isOpen: () => boolean } | null}
 */
export function mountTranscriptPanel({ root, toggle, history, report = () => {} }) {
  if (!root || !toggle || !history) return null;
  const list = root.querySelector("#transcript-list");
  const closeBtn = root.querySelector("#transcript-close");
  const clearBtn = root.querySelector("#transcript-clear");
  const copyBtn = root.querySelector("#transcript-copy");
  const persistBox = /** @type {HTMLInputElement | null} */ (root.querySelector("#transcript-persist"));
  if (!list || !closeBtn || !clearBtn || !copyBtn || !persistBox) return null;

  const render = () => {
    const doc = root.ownerDocument;
    const entries = history.list();
    if (!entries.length) {
      const empty = doc.createElement("div");
      empty.className = "transcript-empty";
      empty.textContent = "Nothing recorded yet — your words and the avatar's replies will appear here.";
      list.replaceChildren(empty);
      return;
    }
    const fragment = doc.createDocumentFragment();
    for (const entry of entries) {
      const row = doc.createElement("div");
      row.className = `transcript-entry transcript-${entry.role}`;
      const meta = doc.createElement("div");
      meta.className = "transcript-meta";
        const time = new Date(entry.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
      meta.textContent = `${entry.role === "user" ? "You" : "Gemma"} · ${time}`;
      const body = doc.createElement("div");
      body.className = "transcript-text";
      body.textContent = entry.text;
      row.append(meta, body);
      fragment.append(row);
    }
    list.replaceChildren(fragment);
    // Newest at the bottom, like every other conversation surface.
    list.scrollTop = list.scrollHeight;
  };

  const isOpen = () => !root.hidden;
  const open = () => {
    root.hidden = false;
    toggle.setAttribute("aria-expanded", "true");
    toggle.classList.add("active");
    render();
  };
  const close = () => {
    root.hidden = true;
    toggle.setAttribute("aria-expanded", "false");
    toggle.classList.remove("active");
    toggle.focus();
  };

  toggle.addEventListener("click", () => (isOpen() ? close() : open()));
  closeBtn.addEventListener("click", close);
  root.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      close();
    }
  });

  clearBtn.addEventListener("click", () => {
    history.clear();
    report("transcript-clear", history.summary());
  });

  copyBtn.addEventListener("click", async () => {
    const text = history.toPlainText();
    if (!text) {
      report("transcript-copy", { empty: true });
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      report("transcript-copy", { ...history.summary(), copied: true });
    } catch (error) {
      report("transcript-copy", { ...history.summary(), copied: false, error: String(error) });
    }
  });

  // Consent gate: default off; turning it off forgets the stored copy.
  persistBox.checked = history.persist;
  persistBox.addEventListener("change", () => {
    history.setPersist(persistBox.checked);
    report("transcript-persist", history.summary());
  });

  history.subscribe(render);
  render();

  return { render, open, close, isOpen };
}
