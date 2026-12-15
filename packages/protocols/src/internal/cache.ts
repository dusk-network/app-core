/** Where an app keeps facts that never change once read (a contract's ID, an approval's transaction), as text by key. */
export type FactCache = { get(key: string): string | null | undefined; set(key: string, value: string): unknown };
