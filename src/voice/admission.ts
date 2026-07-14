export type VoiceAdmissionLease = {
  release(): void;
};

export class VoiceAdmissionController {
  readonly #active = new Map<string, symbol>();

  tryAcquire(key: string): VoiceAdmissionLease | undefined {
    if (this.#active.has(key)) {
      return undefined;
    }
    const generation = Symbol(key);
    this.#active.set(key, generation);
    return {
      release: () => {
        if (this.#active.get(key) === generation) {
          this.#active.delete(key);
        }
      },
    };
  }
}