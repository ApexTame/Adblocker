export function addBounded<T>(set: Set<T>, value: T, limit = 128, pin?: T): void {
  set.delete(value);
  set.add(value);
  if (set.size <= limit) return;
  for (const candidate of set) {
    if (candidate !== pin && candidate !== value) {
      set.delete(candidate);
      if (set.size <= limit) break;
    }
  }
}

export function setBounded<K, V>(map: Map<K, V>, key: K, value: V, limit = 128, pin?: K): void {
  map.delete(key);
  map.set(key, value);
  if (map.size <= limit) return;
  for (const candidate of map.keys()) {
    if (candidate !== pin && candidate !== key) {
      map.delete(candidate);
      if (map.size <= limit) break;
    }
  }
}
