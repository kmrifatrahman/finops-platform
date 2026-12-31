/** Runs `work` for every item, at most `size` at a time; results keep the order of the items. */
export async function inPool<T, R>(
  items: readonly T[],
  size: number,
  work: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const lane = async () => {
    for (;;) {
      const index = next++;
      if (index >= items.length) return;
      results[index] = await work(items[index] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, lane));
  return results;
}

const MAX_PAGES = 500;

/** Reads every page of a list. Fails rather than returning a list that silently stops half-way. */
export async function allPages<T>(
  read: (
    token: string | undefined,
  ) => Promise<{ items: T[] | undefined; next: string | undefined }>,
): Promise<T[]> {
  const all: T[] = [];
  let token: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const { items, next } = await read(token);
    all.push(...(items ?? []));
    if (!next || next === token) return all;
    token = next;
  }
  throw new Error('The list has too many pages');
}
