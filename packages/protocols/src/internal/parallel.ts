/** Slice only the batches about to be read. */
export function* batches<T>(items: Iterable<T>, size: number): Generator<T[]> {
  let batch: T[] = [];

  for (const item of items) {
    batch.push(item);
    if (batch.length === size) {
      yield batch;
      batch = [];
    }
  }
  if (batch.length) yield batch;
}

/** Drain up to four independent reads at a time. Apply successes and the first error in input order. */
export async function readInOrder<T, R>(items: Iterable<T>, read: (item: T) => Promise<R>, apply: (result: R, item: T) => void): Promise<void> {
  for (const group of batches(items, 4)) {
    const results = await Promise.allSettled(group.map(async (item) => ({ item, result: await read(item) })));

    for (const outcome of results) {
      if (outcome.status === "rejected") throw outcome.reason;

      apply(outcome.value.result, outcome.value.item);
    }
  }
}
