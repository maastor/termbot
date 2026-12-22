import type { Ctx } from './update.js';

/** Only the most recent request for an owner's resource can publish a result (including errors). */
const requests = new WeakMap<object, Map<string, symbol>>();

export function claim(owner: object, resource: string): () => boolean {
  let slots = requests.get(owner);
  if (!slots) requests.set(owner, slots = new Map());
  const token = Symbol(resource);
  slots.set(resource, token);
  return () => requests.get(owner)?.get(resource) === token;
}

export function invalidate(owner: object, resource?: string) {
  if (resource === undefined) requests.delete(owner);
  else requests.get(owner)?.delete(resource);
}

export function whileCurrent(ctx: Ctx, valid: () => boolean): Ctx {
  return {
    ...ctx,
    current: () => valid() && ctx.current?.() !== false,
    dispatch(fn) { ctx.dispatch((m) => { if (valid()) fn(m); }); },
  };
}

/** Retain only changes that race an outstanding list read. A deletion is a tombstone, even for an unseen row. */
export class LiveList<T extends { id: string }> {
  private pending = new WeakMap<object, Map<string, T | null>>();

  begin(owner: object) {
    const changes = new Map<string, T | null>();
    this.pending.set(owner, changes);
    const finish = () => this.pending.get(owner) === changes && this.pending.delete(owner);
    return {
      finish,
      merge: (rows: T[]) => {
        if (!finish()) return null;
        const result = new Map(rows.map((row) => [row.id, row]));
        for (const [id, row] of changes) {
          if (row) result.set(id, row);
          else result.delete(id);
        }
        return [...result.values()];
      },
    };
  }

  upsert(owner: object, row: T) { this.pending.get(owner)?.set(row.id, row); }
  remove(owner: object, id: string) { this.pending.get(owner)?.set(id, null); }
  invalidate(owner: object) { this.pending.delete(owner); }
}
