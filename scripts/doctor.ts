/**
 * Read-only configuration doctor. Does not connect to the database, make network requests, start
 * workers or execute a fix. Never logs environment values or raw exceptions.
 */
import { readFileSync } from "node:fs";
import { parse } from "dotenv";
import { installationPreflight } from "../src/lib/installation-preflight.ts";
import type { Env } from "../src/lib/model-gateway.ts";

const HELP = "Usage: npm run [--silent] doctor -- [--env-only] [--json] [--help]\n"
  + "\nInspect local configuration only. No runtime verification or automatic fixes.\n"
  + "By default reads .env and .env.local; process environment takes precedence.\n"
  + "--env-only  Read process environment only.\n"
  + "--json      Print a machine-readable report without environment values.\n"
  + "Exit 1: required configuration blocker. Exit 2: invalid options or local read error.\n";

function readConfiguration(envOnly: boolean): Env {
  let combined: Env = {};
  if (!envOnly) {
    for (const filename of [".env", ".env.local"]) {
      try {
        combined = { ...combined, ...parse(readFileSync(filename)) };
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") {
          // Report a fixed filename and never a parser/OS exception, which can echo input.
          throw new Error(filename === ".env" ? "DOTENV_READ_FAILED" : "DOTENV_LOCAL_READ_FAILED");
        }
      }
    }
  }
  return { ...combined, ...process.env };
}

function main(args: string[]): number {
  if (args.some(arg => !["--env-only", "--json", "--help"].includes(arg))) {
    console.error("Unknown doctor option. Run npm run doctor -- --help.");
    return 2;
  }
  if (args.includes("--help")) {
    console.log(HELP);
    return 0;
  }
  try {
    const report = installationPreflight(readConfiguration(args.includes("--env-only")));
    if (args.includes("--json")) console.log(JSON.stringify(report, null, 2));
    else {
      console.log("Arova installation doctor — configuration only");
      console.log("No credentials, endpoints, or environment values are printed. No runtime checks or fixes were attempted.\n");
      for (const row of report.checks) console.log(`${row.id.padEnd(16)} ${row.state.padEnd(22)} ${row.blocker ? "[BLOCKER] " : ""}${row.nextCheck}`);
      console.log(`\nRequired configuration blockers: ${report.blockers}. Configured-unverified is not production readiness.`);
    }
    return report.blockers > 0 ? 1 : 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    // Only compare to our own sentinels; no exception text is ever echoed.
    console.error(message === "DOTENV_READ_FAILED" ? "Could not read .env." : message === "DOTENV_LOCAL_READ_FAILED" ? "Could not read .env.local." : "Could not inspect configuration.");
    return 2;
  }
}

process.exitCode = main(process.argv.slice(2));
