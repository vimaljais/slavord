export type ActiveTurn = {
  readonly signal: AbortSignal;
  cancel(): void;
  finish(): void;
  isCurrent(): boolean;
};

export class TurnController {
  readonly #active = new Map<string, AbortController>();

  start(key: string): ActiveTurn {
    this.cancel(key);
    const controller = new AbortController();
    this.#active.set(key, controller);
    return {
      signal: controller.signal,
      cancel: () => controller.abort(),
      finish: () => {
        if (this.#active.get(key) === controller) {
          this.#active.delete(key);
        }
      },
      isCurrent: () => this.#active.get(key) === controller && !controller.signal.aborted,
    };
  }

  cancel(key: string): boolean {
    const controller = this.#active.get(key);
    if (!controller) {
      return false;
    }
    this.#active.delete(key);
    controller.abort();
    return true;
  }
}