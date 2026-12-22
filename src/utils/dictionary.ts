export interface InputUsage {
  amount: number;
  files: string[];
}

export type Counts = Record<string, number>;

export function addInputString(
  map: Map<string, InputUsage>,
  translationKey: string,
  fileName: string,
): void {
  const existing = map.get(translationKey);
  if (existing) {
    existing.amount += 1;
    existing.files.push(fileName);
  } else {
    map.set(translationKey, { amount: 1, files: [fileName] });
  }
}

// Enumerate each dictionary once, even when comparing every language pair.
export function indexCounts(counts: Counts) {
  return { counts, keys: Object.keys(counts) };
}

type IndexedCounts = ReturnType<typeof indexCounts>;

export function onlyIn(left: IndexedCounts, right: IndexedCounts): Counts {
  const result: Counts = Object.create(null);
  for (const key of left.keys) {
    if (!Object.hasOwn(right.counts, key)) {
      result[key] = left.counts[key];
    }
  }
  return result;
}
