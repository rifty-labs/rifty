/** Where one install puts each package copy, and which copy every dependency finds (ADR-0042). */

/** The directories Node searches for `name` from the package at `from`, nearest first. */
function slotsFrom(from: string, name: string): string[] {
  const slots: string[] = [];
  for (
    let dir = from;
    dir !== '';
    dir = dir.slice(0, Math.max(0, dir.lastIndexOf('/node_modules/')))
  ) {
    slots.push(`${dir}/node_modules/${name}`);
  }
  slots.push(`node_modules/${name}`);
  return slots;
}

export class PackagePlacement {
  /** Package identity by install path; direct dependencies hold theirs before the walk (ADR-0303). */
  readonly #copies = new Map<string, string>();
  /** Every dependency placed so far, by package name: who asked, and which copy it finds. */
  readonly #found = new Map<string, { from: string; path: string; identity: string }[]>();

  /** The identity already at `node_modules/<name>`, else `identity` takes it. */
  reserveRoot(name: string, identity: string): string {
    const path = `node_modules/${name}`;
    const prior = this.#copies.get(path);
    if (prior === undefined) this.#copies.set(path, identity);
    return prior ?? identity;
  }

  /**
   * The nearest copy the package at `from` already finds if it is this one; else the lockfile's
   * path, else root, else under `from`. `claimed`: this call took a free path.
   */
  place(
    name: string,
    identity: string,
    from: string,
    recorded: string | undefined,
  ): { readonly path: string; readonly claimed: boolean } {
    const slots = slotsFrom(from, name);
    const nearest = slots.findIndex((slot) => this.#copies.has(slot));
    const lockSlot = recorded === undefined ? -1 : slots.indexOf(recorded);
    let slot: number;
    if (
      lockSlot !== -1 &&
      (nearest === -1 || lockSlot < nearest) &&
      !this.#wouldShadow(name, slots[lockSlot]!, identity)
    )
      slot = lockSlot;
    else if (nearest === -1) slot = slots.length - 1;
    else slot = this.#copies.get(slots[nearest]!) === identity ? nearest : 0;
    const path = slots[slot]!;
    const claimed = !this.#copies.has(path);
    if (claimed) this.#copies.set(path, identity);
    const found = this.#found.get(name);
    if (found) found.push({ from, path, identity });
    else this.#found.set(name, [{ from, path, identity }]);
    return { path, claimed };
  }

  /** Undoes a claimed path whose optional package could not be installed. */
  release(path: string): void {
    this.#copies.delete(path);
  }

  /** Would a new copy at `path` hide the different one a package below it already found? */
  #wouldShadow(name: string, path: string, identity: string): boolean {
    const below = path.slice(0, -`node_modules/${name}`.length);
    return (this.#found.get(name) ?? []).some(
      (edge) =>
        edge.identity !== identity &&
        edge.path.length < path.length &&
        `${edge.from}/`.startsWith(below),
    );
  }
}
