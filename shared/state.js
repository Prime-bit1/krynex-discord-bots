/**
 * Resilient JSON persistence for bot state: dedupe keys, last versions, etc.
 * Writes are atomic (temp file + rename) and debounced.
 */
import fs from 'node:fs';
import path from 'node:path';

export class JsonStore {
  constructor(file, defaults = {}) {
    this.file = file;
    this.data = structuredClone(defaults);
    this._timer = null;
    this._loadError = null;
    this._load();
  }

  _load() {
    try {
      if (!fs.existsSync(this.file)) return;
      const raw = fs.readFileSync(this.file, 'utf8').replace(/^\uFEFF/, '');
      if (!raw.trim()) return;
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) this.data = { ...this.data, ...parsed };
    } catch (e) {
      this._loadError = e;
      // Keep the broken file for inspection instead of silently overwriting it.
      try { fs.copyFileSync(this.file, this.file + '.corrupt-' + Date.now()); } catch { /* ignore */ }
    }
  }

  get(key, fallback = undefined) {
    return Object.prototype.hasOwnProperty.call(this.data, key) ? this.data[key] : fallback;
  }

  set(key, value) {
    this.data[key] = value;
    this.scheduleSave();
    return value;
  }

  update(key, fn, fallback = undefined) {
    const next = fn(this.get(key, fallback));
    this.set(key, next);
    return next;
  }

  scheduleSave(delay = 120) {
    if (this._timer) return;
    this._timer = setTimeout(() => {
      this._timer = null;
      this.save();
    }, delay);
    if (typeof this._timer.unref === 'function') this._timer.unref();
  }

  save() {
    try {
      const dir = path.dirname(this.file);
      fs.mkdirSync(dir, { recursive: true });
      const tmp = this.file + '.tmp-' + process.pid;
      fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf8');
      fs.renameSync(tmp, this.file);
    } catch (e) {
      console.error(`[store] could not save ${this.file}: ${e && e.message ? e.message : e}`);
    }
  }

  flush() {
    if (this._timer) { clearTimeout(this._timer); this._timer = null; }
    this.save();
  }
}
