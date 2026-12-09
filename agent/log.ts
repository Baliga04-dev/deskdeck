// Tiny structured console logger: "12:04:31 [obs] connected".

let quiet = false;

export function setQuiet(value: boolean): void {
  quiet = value;
}

function stamp(): string {
  return new Date().toTimeString().slice(0, 8);
}

export function createLogger(scope: string) {
  return {
    info(message: string): void {
      if (!quiet) console.log(`${stamp()} [${scope}] ${message}`);
    },
    warn(message: string): void {
      if (!quiet) console.warn(`${stamp()} [${scope}] ⚠ ${message}`);
    },
    error(message: string, err?: unknown): void {
      if (quiet) return;
      const detail = err instanceof Error ? `: ${err.message}` : err ? `: ${String(err)}` : "";
      console.error(`${stamp()} [${scope}] ✖ ${message}${detail}`);
    },
  };
}

export type Logger = ReturnType<typeof createLogger>;

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
