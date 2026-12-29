// Keep this tab functional when browser storage is disabled or full. Cache
// only in-memory overrides from failed writes, including removals.
export function preferences(area: "localStorage" | "sessionStorage") {
  const fallback = new Map<string, string | null>();
  function write(key: string, value: string | null) {
    try {
      if (value === null) window[area].removeItem(key);
      else window[area].setItem(key, value);
      fallback.delete(key);
    } catch {
      fallback.set(key, value);
    }
  }
  return {
    getItem(key: string) {
      if (fallback.has(key)) return fallback.get(key) ?? null;
      try { return window[area].getItem(key); } catch { return null; }
    },
    setItem: (key: string, value: string) => write(key, value),
    removeItem: (key: string) => write(key, null),
    clearMemory: () => fallback.clear()
  };
}

export const studioPrefs = preferences("localStorage");
export const tabPrefs = preferences("sessionStorage");
