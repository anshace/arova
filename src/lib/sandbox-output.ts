import { Buffer } from "node:buffer";
import type { Readable } from "node:stream";

export const SANDBOX_OUTPUT_LIMIT = 20_000;
const DIAGNOSTIC_LIMIT = 512;
const NL = "\n";

// Keep UTF-16 prefixes well formed, including at the displayed output boundary.
function textPrefix(value: string, limit: number, incomplete = value.length > limit): string {
  let prefix = value.slice(0, limit);
  if (incomplete && /[\uD800-\uDBFF]$/.test(prefix)) prefix = prefix.slice(0, -1);
  return prefix.toWellFormed();
}

/** A fixed-size buffer copies only the retained prefix; it does not retain whole source chunks. */
export class BoundedTextCapture {
  readonly #buffer: Buffer;
  #storedUnits = 0;
  #receivedUnits = 0;

  constructor(limit = SANDBOX_OUTPUT_LIMIT) {
    this.#buffer = Buffer.alloc(limit * 2);
  }

  append(chunk: string): void {
    this.#receivedUnits += chunk.length;
    const remainingBytes = this.#buffer.length - this.#storedUnits * 2;
    if (remainingBytes > 0) {
      // UTF-16LE keeps surrogate halves across string chunks until the complete prefix is read.
      this.#storedUnits += this.#buffer.write(chunk, this.#storedUnits * 2, remainingBytes, "utf16le") / 2;
    }
  }

  snapshot(): { text: string; unitsReceived: number } {
    const text = this.#buffer.toString("utf16le", 0, this.#storedUnits * 2);
    return { text: textPrefix(text, this.#storedUnits, this.#receivedUnits > this.#storedUnits), unitsReceived: this.#receivedUnits };
  }
}

export type SandboxRunnerResult = {
  code: number | null;
  stdout: string;
  stderr: string;
  /** Actual decoded UTF-16 units received, before prefix retention or whitespace normalization. */
  stdoutUnits?: number;
  stderrUnits?: number;
  /** Runner-level diagnostics (e.g. timeout), separate from process output. */
  diagnostic?: string;
};

function captureStream(stream: Readable): BoundedTextCapture {
  const capture = new BoundedTextCapture();
  // The stream decoder, unlike per-Buffer conversion, preserves UTF-8 split across chunks.
  stream.setEncoding("utf8");
  stream.on("data", (chunk: string) => { capture.append(chunk); });
  return capture;
}

function boundedDiagnostic(text: string): string {
  return text.length <= DIAGNOSTIC_LIMIT
    ? text.toWellFormed()
    : textPrefix(text, DIAGNOSTIC_LIMIT - 1) + "…";
}

/** Drain both streams independently, even once their prefixes are full. */
export function captureRunnerOutput(stdout: Readable, stderr: Readable) {
  const out = captureStream(stdout), err = captureStream(stderr);
  return (code: number | null, ...diagnostics: string[]): SandboxRunnerResult => {
    const a = out.snapshot(), b = err.snapshot();
    return {
      code, stdout: a.text, stderr: b.text,
      stdoutUnits: a.unitsReceived, stderrUnits: b.unitsReceived,
      diagnostic: boundedDiagnostic(diagnostics.map(boundedDiagnostic).filter(Boolean).join(NL)),
    };
  };
}

export function stdoutCaptureTruncated(result: SandboxRunnerResult): boolean {
  return (result.stdoutUnits ?? result.stdout.length) > result.stdout.length;
}

export function formatSandboxOutput(result: SandboxRunnerResult, options: { stderrOnly?: boolean } = {}): string {
  const stdoutUnits = result.stdoutUnits ?? result.stdout.length;
  const stderrUnits = result.stderrUnits ?? result.stderr.length;
  const clipped = (!options.stderrOnly && stdoutCaptureTruncated(result)) || stderrUnits > result.stderr.length;
  const text = [options.stderrOnly ? "" : result.stdout, result.stderr].filter(Boolean).join(NL).trim();
  const limit = SANDBOX_OUTPUT_LIMIT.toLocaleString("en-US");
  let output = textPrefix(text, SANDBOX_OUTPUT_LIMIT);
  if (clipped) {
    // Do not claim a combined normalized length once we have discarded stream data.
    output += (output ? NL : "") + `… output capture truncated (received stdout ${stdoutUnits.toLocaleString("en-US")} and stderr ${stderrUnits.toLocaleString("en-US")} decoded UTF-16 units; retained at most ${limit} per stream; display limited to ${limit}).`;
  } else if (text.length > SANDBOX_OUTPUT_LIMIT) {
    output += NL + `… truncated at ${limit} characters of ${text.length.toLocaleString("en-US")} (UTF-16 units)`;
  }
  const diagnostic = boundedDiagnostic(result.diagnostic ?? "").trim();
  return [output, diagnostic].filter(Boolean).join(NL);
}
