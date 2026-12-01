// At most one fetch runs at a time. During a batch, loadNext waits and returns null on success.
// loadAll joins another loadAll, or waits for a retry batch or single fetch to settle and rechecks.
// retryFailed returns the running batch or active fetch.
// Never call loadNext, loadFirst, loadAll, or retryFailed from onPart: doing so can deadlock.
// Calls in the synchronous callback reject. Calls after await cannot be detected. status() is safe.
function createPartLoader({ parts, versions = {}, stamp, fetchJson }) {
  const pending = [...parts], loaded = new Set(), failed = new Set();
  let active = null, batch = null, retrying = false, inOnPart = false;
  const rejectReentry = () => Promise.reject(new Error("createPartLoader: re-entrant call from onPart"));
  function notify(onPart, part) {
    inOnPart = true;
    try {
      return onPart(part);
    } finally {
      inOnPart = false;
    }
  }
  function loadNext() {
    if (inOnPart) return rejectReentry();
    if (batch) return batch.then(() => null);
    return nextPart();
  }
  function nextPart() {
    if (active) return active;
    if (!pending.length) return Promise.resolve(null);
    const name = pending.shift();
    return loadPart(name);
  }
  function loadPart(name) {
    active = Promise.resolve().then(() => fetchJson("data/" + name + "?v=" + (versions[name] || stamp)))
      .then(items => {
        if (!Array.isArray(items)) throw new Error("Invalid part");
        loaded.add(name);
        return { name, items };
      }).catch(() => { failed.add(name); return null; }).finally(() => { active = null; });
    return active;
  }
  async function loadFirst() {
    if (inOnPart) return rejectReentry();
    while (pending.length || active) { const part = await loadNext(); if (part) return part; }
    return null;
  }
  function loadAll(onPart = () => {}) {
    if (inOnPart) return rejectReentry();
    if (batch && !retrying) return batch;
    const running = batch || active;
    if (running) {
      const resume = () => loadAll(onPart);
      return running.then(resume, resume);
    }
    batch = (async () => {
      while (pending.length || active) { const part = await nextPart(); if (part) await notify(onPart, part); }
    })().finally(() => { batch = null; });
    return batch;
  }
  function retryFailed(onPart = () => {}) {
    if (inOnPart) return rejectReentry();
    if (active || batch) return batch || active;
    const retry = [...failed]; failed.clear();
    retrying = true;
    batch = (async () => {
      for (const name of retry) {
        const part = await loadPart(name);
        if (part) await notify(onPart, part);
      }
    })().finally(() => { retrying = false; batch = null; });
    return batch;
  }
  return { loadNext, loadFirst, loadAll, retryFailed,
    status: () => ({ total: parts.length, loaded: loaded.size, failed: [...failed], pending: pending.length, busy: !!(active || batch) }) };
}
if (typeof module !== "undefined" && module.exports) module.exports = { createPartLoader };
