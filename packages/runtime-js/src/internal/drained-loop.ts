/** The loop a drain judges, and what came to its process from outside while nothing held it. */
export class DrainedLoop {
  readonly #owner: { loop: DrainedLoop | null };
  readonly #held: () => boolean;
  readonly #schedule: (task: () => void) => void;
  #parked: (() => void) | null = null;
  readonly #unread: (() => void)[] = [];

  constructor(
    owner: { loop: DrainedLoop | null },
    held: () => boolean,
    schedule: (task: () => void) => void,
  ) {
    this.#owner = owner;
    this.#held = held;
    this.#schedule = schedule;
    // Restore the previous drain's task before this one queues its first check.
    owner.loop?.wake();
    owner.loop = this;
  }

  /** A newer drain can take the loop during a check. Only its owner can sleep. */
  park(check: () => void): boolean {
    if (this.#owner.loop !== this) return false;
    this.#parked = check;
    return true;
  }

  wake(): void {
    const check = this.#parked;
    if (check === null) return;
    this.#parked = null;
    this.#schedule(check);
  }

  /** As Node's loop: one nothing holds reads it only if it goes on (`kept`), one that ends never does. */
  read(run: () => void, kept: () => void): void {
    if (this.#held()) run();
    else this.#unread.push(kept);
  }

  /** It goes on. Each a task of its own: a listener's throw is not the drain's. */
  goOn(schedule = this.#schedule): void {
    for (const run of this.#unread.splice(0)) schedule(run);
  }

  /** The drain stops judging it, and it lives on: a server listens. */
  release(): void {
    this.end();
    this.goOn();
  }

  /** What came for it unread is dropped with it. */
  end(): void {
    if (this.#owner.loop === this) this.#owner.loop = null;
  }
}
