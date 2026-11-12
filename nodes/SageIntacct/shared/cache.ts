interface CacheEntry {
	expires: number;
	value: Promise<unknown>;
}

export interface TtlCache {
	/** The cached value of the key, or the value of `load`. A failed load is not kept. */
	get<T>(key: string, load: () => Promise<T>): Promise<T>;
	clear(): void;
}

/** A cache of promises for each process. The oldest entries go first when the cache is full. */
export function createTtlCache(ttlMs: number, maxEntries: number): TtlCache {
	const entries = new Map<string, CacheEntry>();
	return {
		async get<T>(key: string, load: () => Promise<T>): Promise<T> {
			const now = Date.now();
			const entry = entries.get(key);
			if (entry && entry.expires > now) return (await entry.value) as T;
			if (entries.size >= maxEntries) {
				for (const [oldKey, oldEntry] of entries) {
					if (oldEntry.expires <= now) entries.delete(oldKey);
				}
				// A Map keeps insertion order, so the first key is the oldest entry.
				while (entries.size >= maxEntries) entries.delete(entries.keys().next().value as string);
			}
			const value = load();
			entries.set(key, { expires: now + ttlMs, value });
			value.catch(() => {
				if (entries.get(key)?.value === value) entries.delete(key);
			});
			return await value;
		},
		clear() {
			entries.clear();
		},
	};
}
