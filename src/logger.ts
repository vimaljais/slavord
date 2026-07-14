export type LogFields = Record<string, unknown>;

export class Logger {
  constructor(private readonly component: string) {}

  info(event: string, fields: LogFields = {}): void {
    this.#write("info", event, fields);
  }

  warn(event: string, fields: LogFields = {}): void {
    this.#write("warn", event, fields);
  }

  error(event: string, error: unknown, fields: LogFields = {}): void {
    this.#write("error", event, {
      ...fields,
      error: error instanceof Error ? error.message : String(error),
    });
  }

  #write(level: "info" | "warn" | "error", event: string, fields: LogFields): void {
    const line = JSON.stringify({
      time: new Date().toISOString(),
      level,
      component: this.component,
      event,
      ...fields,
    });
    (level === "error" ? console.error : level === "warn" ? console.warn : console.log)(line);
  }
}