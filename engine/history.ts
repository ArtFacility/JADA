// Undo: a list of states. What it costs is what each step did not share with the one before.
export interface Step<S> {
  state: S;
  label: string;
  bytes: number;
}

export class History<S> {
  private steps: Step<S>[] = [];
  private at = -1;
  private key = '';
  private when = 0;
  private readonly cost: (now: S, before: S) => number;
  private readonly limit: number;

  constructor(cost: (now: S, before: S) => number, limit = 512 * 2 ** 20) {
    this.cost = cost;
    this.limit = limit;
  }

  start(state: S) {
    this.steps = [{ state, label: '', bytes: 0 }];
    this.at = 0;
    this.key = '';
  }

  get now(): S {
    return this.steps[this.at]!.state;
  }

  /** key: changes with the same key that follow each other quickly count as one step, like dragging a slider. */
  push(state: S, label: string, key = '', time = Date.now()) {
    const before = this.now;
    if (state === before) return;
    const joined =
      key &&
      key === this.key &&
      time - this.when < 1500 &&
      this.at > 0 &&
      this.at === this.steps.length - 1;
    this.key = key;
    this.when = time;
    if (joined) {
      const s = this.steps[this.at]!;
      s.state = state;
      s.bytes = this.cost(state, this.steps[this.at - 1]!.state) + this.cost(this.steps[this.at - 1]!.state, state);
      return;
    }
    this.steps.length = this.at + 1;
    this.steps.push({ state, label, bytes: this.cost(state, before) + this.cost(before, state) });
    this.at++;
    this.trim();
  }

  /** Puts the present in another state without a step of undo, for example when a palette changed elsewhere. */
  replace(f: (s: S) => S) {
    for (const s of this.steps) s.state = f(s.state);
  }

  private trim() {
    let sum = 0;
    for (const s of this.steps) sum += s.bytes;
    while (this.steps.length > 2 && this.at > 1 && (sum > this.limit || this.steps.length > 1000)) {
      sum -= this.steps[1]!.bytes;
      this.steps.shift();
      this.steps[0]!.bytes = 0;
      this.at--;
    }
  }

  undo(): Step<S> | null {
    if (this.at < 1) return null;
    this.key = '';
    const l = this.steps[this.at]!.label;
    this.at--;
    return { ...this.steps[this.at]!, label: l };
  }

  redo(): Step<S> | null {
    if (this.at >= this.steps.length - 1) return null;
    this.key = '';
    this.at++;
    return this.steps[this.at]!;
  }

  get canUndo() {
    return this.at > 0;
  }

  get canRedo() {
    return this.at < this.steps.length - 1;
  }

  get bytes() {
    return this.steps.reduce((n, s) => n + s.bytes, 0);
  }
}
