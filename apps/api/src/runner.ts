import { execFile, spawn } from "node:child_process";
import { constants as fsConstants } from "node:fs";
import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { InstructionJson } from "@clause/abi3";

const execFileAsync = promisify(execFile);
const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(THIS_DIR, "../../..");

export const DEFAULT_SOLVER_TIMEOUT_MS = 10_000;
export const DEFAULT_WALL_TIMEOUT_MS = 30_000;
export const DEFAULT_MAX_CONCURRENT_JOBS = 2;
export const DEFAULT_MAX_Z3_JOBS = 1;
const MAX_OUTPUT_BYTES = 2 * 1024 * 1024;

function parsePositiveIntEnv(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const n = Number.parseInt(raw.trim(), 10);
  return Number.isFinite(n) && n >= 1 ? n : fallback;
}

export interface ToolchainStatus {
  pruvBin: string;
  z3Bin: string;
  encoderBin: string;
  pruvAvailable: boolean;
  z3Available: boolean;
  encoderAvailable: boolean;
  pruvVersion: string | null;
  z3Version: string | null;
}

export interface EncodedOpeningResult {
  address: string;
  opening_hex: string;
  code_id: string;
  state_hex: string;
}

export class Semaphore {
  private active = 0;
  private peak = 0;
  private queue: Array<() => void> = [];

  constructor(public readonly max: number) {
    if (!Number.isInteger(max) || max < 1) {
      throw new Error(`Semaphore max must be a positive integer, got ${max}`);
    }
  }

  get activeCount(): number {
    return this.active;
  }

  get peakActive(): number {
    return this.peak;
  }

  get queuedCount(): number {
    return this.queue.length;
  }

  async acquire(): Promise<() => void> {
    if (this.active < this.max) {
      this.active += 1;
      if (this.active > this.peak) this.peak = this.active;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        this.release();
      };
    }
    return new Promise((resolve) => {
      this.queue.push(() => {
        this.active += 1;
        if (this.active > this.peak) this.peak = this.active;
        let released = false;
        resolve(() => {
          if (released) return;
          released = true;
          this.release();
        });
      });
    });
  }

  private release(): void {
    this.active -= 1;
    const next = this.queue.shift();
    if (next) next();
  }
}

async function resolveExecutable(
  envValue: string | undefined,
  name: string,
): Promise<string> {
  if (envValue && envValue.trim().length > 0) {
    return envValue.trim();
  }
  const candidates = [
    join(homedir(), ".local", "bin", name),
    join(homedir(), ".cargo", "bin", name),
    name,
  ];
  for (const candidate of candidates) {
    if (candidate.includes("/")) {
      try {
        await access(candidate, fsConstants.X_OK);
        return candidate;
      } catch {
        continue;
      }
    }
  }
  return name;
}

async function probeBinary(
  bin: string,
  args: string[],
): Promise<string | null> {
  try {
    const { stdout, stderr } = await execFileAsync(bin, args, {
      shell: false,
      timeout: 3000,
      maxBuffer: 64 * 1024,
    });
    const text = (stdout || stderr).trim().split("\n")[0] ?? "";
    return text || "ok";
  } catch {
    return null;
  }
}

export interface Diagnostic {
  line: number | null;
  column: number | null;
  message: string;
}

export function parsePruvDiagnostics(stderr: string): Diagnostic[] {
  const lines = stderr
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  const diags: Diagnostic[] = [];
  for (const line of lines) {
    // Format from noid_pruv: "pruv: /tmp/.../contract.pruv:12:5: message"
    const match = line.match(/contract\.pruv:(\d+):(\d+):\s*(.+)$/);
    if (match) {
      diags.push({
        line: Number(match[1]),
        column: Number(match[2]),
        message: match[3]!,
      });
      continue;
    }
    const stripped = line
      .replace(/^pruv:\s*/, "")
      .replace(/^\/[^\s:]+contract\.pruv:/, "");
    diags.push({ line: null, column: null, message: stripped });
  }
  return diags;
}

/**
 * Parse a Z3 SMT-LIB2 `(get-model)` response into lossless canonical decimal u64 / boolean strings.
 */
export function parseZ3Model(modelText: string): Record<string, string> {
  const out: Record<string, string> = {};
  const defRe =
    /\(define-fun\s+([a-zA-Z0-9_]+)\s*\(\s*\)\s*(?:\(\s*_\s*BitVec\s+64\s*\)|Bool)\s+([^\s)]+)\s*\)/g;
  let match: RegExpExecArray | null;
  while ((match = defRe.exec(modelText)) !== null) {
    const name = match[1]!;
    const rawVal = match[2]!;
    if (rawVal.startsWith("#x")) {
      out[name] = BigInt("0x" + rawVal.slice(2)).toString(10);
    } else if (rawVal.startsWith("#b")) {
      out[name] = BigInt("0b" + rawVal.slice(2)).toString(10);
    } else if (rawVal === "true" || rawVal === "false") {
      out[name] = rawVal;
    } else {
      out[name] = rawVal;
    }
  }
  return out;
}

/**
 * Count scratch registers used by compiled ABI 3 instructions.
 */
export function countScratchUsed(instructions: InstructionJson[]): number {
  const used = new Set<string>();
  for (const instr of instructions) {
    if (instr.destination === "scratch0" || instr.destination === "scratch1") {
      used.add(instr.destination);
    }
    if (instr.left === "scratch0" || instr.left === "scratch1")
      used.add(instr.left);
    if (instr.right === "scratch0" || instr.right === "scratch1")
      used.add(instr.right);
    if (
      instr.predicate.source === "scratch0" ||
      instr.predicate.source === "scratch1"
    ) {
      used.add(instr.predicate.source);
    }
  }
  return used.size;
}

async function resolveEncoderExecutable(
  envValue: string | undefined,
): Promise<string> {
  if (envValue && envValue.trim().length > 0) {
    return envValue.trim();
  }
  const candidates = [
    join(REPO_ROOT, "tools", "clause-encoder", "target", "release", "clause-encoder"),
    join(REPO_ROOT, "tools", "clause-encoder", "target", "debug", "clause-encoder"),
    join(homedir(), ".local", "bin", "clause-encoder"),
    "clause-encoder",
  ];
  for (const candidate of candidates) {
    if (candidate.includes("/")) {
      try {
        await access(candidate, fsConstants.X_OK);
        return candidate;
      } catch {
        continue;
      }
    }
  }
  return "clause-encoder";
}

async function probeEncoder(bin: string): Promise<boolean> {
  try {
    await access(bin, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export class PruvRunner {
  private readonly jobSemaphore: Semaphore;
  private readonly z3Semaphore: Semaphore;
  private status: ToolchainStatus | null = null;

  constructor(
    private readonly options: {
      pruvBin?: string;
      z3Bin?: string;
      encoderBin?: string;
      wallTimeoutMs?: number;
      maxConcurrency?: number;
      maxZ3Jobs?: number;
    } = {},
  ) {
    const maxJobs =
      options.maxConcurrency ??
      parsePositiveIntEnv(
        process.env.CLAUSE_MAX_CONCURRENT_JOBS,
        DEFAULT_MAX_CONCURRENT_JOBS,
      );
    const maxZ3 =
      options.maxZ3Jobs ??
      parsePositiveIntEnv(process.env.CLAUSE_MAX_Z3_JOBS, DEFAULT_MAX_Z3_JOBS);
    this.jobSemaphore = new Semaphore(maxJobs);
    this.z3Semaphore = new Semaphore(Math.min(maxZ3, maxJobs));
  }

  getLimits(): {
    maxConcurrentJobs: number;
    maxZ3Jobs: number;
    activeJobs: number;
    activeZ3Jobs: number;
    peakJobs: number;
    peakZ3Jobs: number;
  } {
    return {
      maxConcurrentJobs: this.jobSemaphore.max,
      maxZ3Jobs: this.z3Semaphore.max,
      activeJobs: this.jobSemaphore.activeCount,
      activeZ3Jobs: this.z3Semaphore.activeCount,
      peakJobs: this.jobSemaphore.peakActive,
      peakZ3Jobs: this.z3Semaphore.peakActive,
    };
  }

  async getStatus(refresh = false): Promise<ToolchainStatus> {
    if (this.status && !refresh) return this.status;
    const pruvBin = await resolveExecutable(
      this.options.pruvBin ?? process.env.PRUV_BIN,
      "pruv",
    );
    const z3Bin = await resolveExecutable(
      this.options.z3Bin ?? process.env.Z3_BIN,
      "z3",
    );
    const encoderBin = await resolveEncoderExecutable(
      this.options.encoderBin ?? process.env.CLAUSE_ENCODER_BIN,
    );
    const [pruvVersion, z3Version, encoderAvailable] = await Promise.all([
      probeBinary(pruvBin, ["--version"]),
      probeBinary(z3Bin, ["--version"]),
      probeEncoder(encoderBin),
    ]);
    this.status = {
      pruvBin,
      z3Bin,
      encoderBin,
      pruvAvailable: pruvVersion !== null,
      z3Available: z3Version !== null,
      encoderAvailable,
      pruvVersion,
      z3Version,
    };
    return this.status;
  }

  async encodeDefinition(definition: unknown): Promise<
    | ({ ok: true; durationMs: number } & EncodedOpeningResult)
    | { ok: false; error: string; durationMs: number }
  > {
    const release = await this.jobSemaphore.acquire();
    try {
      return await this.encodeDefinitionUnlocked(definition);
    } finally {
      release();
    }
  }

  private async encodeDefinitionUnlocked(definition: unknown): Promise<
    | ({ ok: true; durationMs: number } & EncodedOpeningResult)
    | { ok: false; error: string; durationMs: number }
  > {
    const status = await this.getStatus();
    const started = Date.now();
    if (!status.encoderAvailable) {
      return {
        ok: false,
        error: "clause-encoder binary is not available on this host",
        durationMs: Date.now() - started,
      };
    }

    const timeoutMs = this.options.wallTimeoutMs ?? DEFAULT_SOLVER_TIMEOUT_MS;
    return await new Promise((resolvePromise) => {
      const child = spawn(status.encoderBin, [], {
        shell: false,
        stdio: ["pipe", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      let settled = false;

      const done = (
        res:
          | ({ ok: true; durationMs: number } & EncodedOpeningResult)
          | { ok: false; error: string; durationMs: number },
      ) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolvePromise(res);
      };

      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        done({
          ok: false,
          error: "clause-encoder timed out",
          durationMs: Date.now() - started,
        });
      }, timeoutMs);

      child.stdout.on("data", (chunk: Buffer) => {
        stdout += chunk.toString("utf8");
        if (stdout.length > MAX_OUTPUT_BYTES) {
          child.kill("SIGKILL");
          done({
            ok: false,
            error: "clause-encoder output exceeded limit",
            durationMs: Date.now() - started,
          });
        }
      });
      child.stderr.on("data", (chunk: Buffer) => {
        if (stderr.length < 64 * 1024) {
          stderr += chunk.toString("utf8");
        }
      });
      child.on("error", (err) => {
        done({
          ok: false,
          error: err.message,
          durationMs: Date.now() - started,
        });
      });
      child.on("close", (code) => {
        if (code !== 0) {
          done({
            ok: false,
            error: stderr.trim() || `clause-encoder exited with code ${code}`,
            durationMs: Date.now() - started,
          });
          return;
        }
        try {
          const parsed = JSON.parse(stdout) as EncodedOpeningResult;
          done({
            ok: true,
            address: parsed.address,
            opening_hex: parsed.opening_hex,
            code_id: parsed.code_id,
            state_hex: parsed.state_hex,
            durationMs: Date.now() - started,
          });
        } catch {
          done({
            ok: false,
            error: "Invalid JSON emitted by clause-encoder",
            durationMs: Date.now() - started,
          });
        }
      });

      child.stdin.write(JSON.stringify(definition));
      child.stdin.end();
    });
  }

  private async withTempWorkspace<T>(
    source: string,
    params: Record<string, string | boolean>,
    fn: (paths: {
      dir: string;
      sourcePath: string;
      paramsPath: string;
    }) => Promise<T>,
  ): Promise<T> {
    const dir = await mkdtemp(join(tmpdir(), "clause-pruv-"));
    try {
      const sourcePath = join(dir, "contract.pruv");
      const paramsPath = join(dir, "params.json");
      await writeFile(sourcePath, source, { encoding: "utf8", mode: 0o600 });
      await writeFile(paramsPath, JSON.stringify(params, null, 2), {
        encoding: "utf8",
        mode: 0o600,
      });
      return await fn({ dir, sourcePath, paramsPath });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  private async runExec(
    bin: string,
    args: string[],
    timeoutMs: number,
  ): Promise<{
    stdout: string;
    stderr: string;
    exitCode: number;
    timedOut: boolean;
  }> {
    return new Promise((resolve) => {
      execFile(
        bin,
        args,
        {
          shell: false,
          timeout: timeoutMs,
          maxBuffer: MAX_OUTPUT_BYTES,
          killSignal: "SIGKILL",
        },
        (error, stdout, stderr) => {
          if (!error) {
            resolve({ stdout, stderr, exitCode: 0, timedOut: false });
            return;
          }
          const e = error as NodeJS.ErrnoException & {
            killed?: boolean;
            code?: number | string;
          };
          if (e.killed || e.code === "ETIMEDOUT") {
            resolve({
              stdout: stdout ?? "",
              stderr: stderr || `Process timed out after ${timeoutMs}ms`,
              exitCode: 124,
              timedOut: true,
            });
            return;
          }
          resolve({
            stdout: stdout ?? "",
            stderr: stderr || error.message,
            exitCode: typeof e.code === "number" ? e.code : 1,
            timedOut: false,
          });
        },
      );
    });
  }

  async compile(source: string, params: Record<string, string | boolean>) {
    const status = await this.getStatus();
    if (!status.pruvAvailable) {
      return {
        ok: false as const,
        error: "pruv binary is not available on this host",
        diagnostics: [
          { line: null, column: null, message: "pruv binary not found" },
        ],
      };
    }

    const release = await this.jobSemaphore.acquire();
    const timeoutMs = this.options.wallTimeoutMs ?? DEFAULT_WALL_TIMEOUT_MS;
    const started = Date.now();
    try {
      return await this.withTempWorkspace(
        source,
        params,
        async ({ dir, sourcePath, paramsPath }) => {
          const checkRes = await this.runExec(
            status.pruvBin,
            ["check", sourcePath, "--params", paramsPath],
            timeoutMs,
          );
          if (checkRes.exitCode !== 0) {
            return {
              ok: false as const,
              error: checkRes.timedOut
                ? "Compiler timed out"
                : "Compilation failed",
              diagnostics: parsePruvDiagnostics(checkRes.stderr),
              durationMs: Date.now() - started,
              rawOutput: checkRes.stderr || checkRes.stdout,
            };
          }

          const outPath = join(dir, "contract.json");
          const buildRes = await this.runExec(
            status.pruvBin,
            ["build", sourcePath, "--params", paramsPath, "--out", outPath],
            timeoutMs,
          );
          if (buildRes.exitCode !== 0) {
            return {
              ok: false as const,
              error: buildRes.timedOut ? "Compiler timed out" : "Build failed",
              diagnostics: parsePruvDiagnostics(buildRes.stderr),
              durationMs: Date.now() - started,
              rawOutput: buildRes.stderr || buildRes.stdout,
            };
          }

          const defText = await readFile(outPath, "utf8");
          const parsed = JSON.parse(defText) as {
            kind: string;
            definition: {
              state: [string, string];
              program: InstructionJson[];
              [k: string]: unknown;
            };
          };

          // Parse check stdout: "Name: ABI 3, 3/16 instructions, 2/2 state registers, 2 postconditions"
          const summaryMatch = checkRes.stdout.match(
            /ABI 3,\s*(\d+)\/16 instructions,\s*(\d+)\/2 state registers,\s*(\d+) postconditions/,
          );
          const instructions = parsed.definition.program ?? [];
          const opCount = summaryMatch
            ? Number(summaryMatch[1])
            : instructions.length;
          const stateUsed = summaryMatch ? Number(summaryMatch[2]) : 2;
          const postconditions = summaryMatch ? Number(summaryMatch[3]) : 0;

          // Normalize numeric u64 policy fields emitted by pruv build to canonical decimal strings
          // so downstream JSON API consumers stay strictly lossless.
          const rawDef = parsed.definition;
          const normalizedDef = {
            ...rawDef,
            deadline_height: String(rawDef.deadline_height),
            max_fee_micronoid: String(rawDef.max_fee_micronoid),
            max_payout_micronoid: String(rawDef.max_payout_micronoid),
            min_retained_micronoid: String(rawDef.min_retained_micronoid),
          };

          const wrappedDef = { kind: parsed.kind, definition: normalizedDef };
          let encoded: Partial<EncodedOpeningResult> = {};
          if (status.encoderAvailable) {
            const encRes = await this.encodeDefinitionUnlocked(wrappedDef);
            if (encRes.ok) {
              encoded = {
                address: encRes.address,
                opening_hex: encRes.opening_hex,
                code_id: encRes.code_id,
                state_hex: encRes.state_hex,
              };
            }
          }

          return {
            ok: true as const,
            definition: wrappedDef,
            instructions,
            state: parsed.definition.state,
            opCount,
            stateUsed,
            scratchUsed: countScratchUsed(instructions),
            postconditions,
            diagnostics: [] as Diagnostic[],
            durationMs: Date.now() - started,
            rawOutput: checkRes.stdout.trim(),
            ...encoded,
          };
        },
      );
    } finally {
      release();
    }
  }

  async smt(source: string, params: Record<string, string | boolean>) {
    const status = await this.getStatus();
    if (!status.pruvAvailable) {
      return {
        ok: false as const,
        error: "pruv binary is not available on this host",
        diagnostics: [
          { line: null, column: null, message: "pruv binary not found" },
        ],
      };
    }

    const release = await this.jobSemaphore.acquire();
    const timeoutMs = this.options.wallTimeoutMs ?? DEFAULT_WALL_TIMEOUT_MS;
    const started = Date.now();
    try {
      return await this.withTempWorkspace(
        source,
        params,
        async ({ dir, sourcePath, paramsPath }) => {
          const smtPath = join(dir, "query.smt2");
          const res = await this.runExec(
            status.pruvBin,
            ["smt", sourcePath, "--params", paramsPath, "--out", smtPath],
            timeoutMs,
          );
          if (res.exitCode !== 0) {
            return {
              ok: false as const,
              error: res.timedOut
                ? "SMT export timed out"
                : "SMT export failed",
              diagnostics: parsePruvDiagnostics(res.stderr),
              durationMs: Date.now() - started,
              rawOutput: res.stderr || res.stdout,
            };
          }
          const smtText = await readFile(smtPath, "utf8");
          return {
            ok: true as const,
            smt: smtText,
            durationMs: Date.now() - started,
          };
        },
      );
    } finally {
      release();
    }
  }

  /**
   * Generates SMT-LIB2 via real `pruv smt`, then runs real `z3 -in -smt2` interactively.
   * When Query 1 is `sat` (feasible) and Query 2 is `sat` (violation found), issues
   * `(get-model)` to extract a concrete counterexample.
   */
  private async runZ3WithModel(
    z3Bin: string,
    smtQuery: string,
    wallTimeoutMs: number,
  ): Promise<{
    verdicts: string[];
    rawStdout: string;
    rawStderr: string;
    modelText: string | null;
    timedOut: boolean;
    exitCode: number | null;
  }> {
    return new Promise((resolve) => {
      const child = spawn(z3Bin, ["-in", "-smt2"], {
        shell: false,
        stdio: ["pipe", "pipe", "pipe"],
      });

      let stdout = "";
      let stderr = "";
      let requestedModel = false;
      let sentExit = false;
      let timedOut = false;
      let settled = false;

      const finish = (exitCode: number | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const tokens = stdout
          .split(/\s+/)
          .filter((t) => t === "sat" || t === "unsat" || t === "unknown");
        const modelStart = stdout.indexOf("(model");
        const modelStartAlt = stdout.indexOf("(\n  (define-fun");
        const idx = modelStart >= 0 ? modelStart : modelStartAlt;
        const modelText = idx >= 0 ? stdout.slice(idx).trim() : null;
        resolve({
          verdicts: tokens.slice(0, 2),
          rawStdout: stdout,
          rawStderr: stderr,
          modelText,
          timedOut,
          exitCode,
        });
      };

      const timer = setTimeout(() => {
        timedOut = true;
        child.kill("SIGKILL");
        finish(124);
      }, wallTimeoutMs);

      child.stdout.on("data", (chunk: Buffer) => {
        stdout += chunk.toString("utf8");
        if (stdout.length > MAX_OUTPUT_BYTES) {
          child.kill("SIGKILL");
          finish(1);
          return;
        }
        const tokens = stdout
          .split(/\s+/)
          .filter((t) => t === "sat" || t === "unsat" || t === "unknown");
        if (!requestedModel && tokens.length >= 2) {
          requestedModel = true;
          if (tokens[0] === "sat" && tokens[1] === "sat") {
            child.stdin.write("(get-model)\n(exit)\n");
            sentExit = true;
          } else if (!sentExit) {
            child.stdin.write("(exit)\n");
            sentExit = true;
          }
        }
      });

      child.stderr.on("data", (chunk: Buffer) => {
        if (stderr.length < 64 * 1024) {
          stderr += chunk.toString("utf8");
        }
      });

      child.on("error", (err) => {
        stderr += err.message;
        finish(1);
      });

      child.on("close", (code) => finish(code));

      // Keep stdin open until Z3 responds with both verdicts so we can request (get-model).
      child.stdin.write(smtQuery.endsWith("\n") ? smtQuery : smtQuery + "\n");
    });
  }

  async verify(source: string, params: Record<string, string | boolean>) {
    const status = await this.getStatus();
    if (!status.pruvAvailable || !status.z3Available) {
      return {
        ok: false as const,
        error:
          `Missing required binary: ${!status.pruvAvailable ? "pruv " : ""}${!status.z3Available ? "z3" : ""}`.trim(),
        diagnostics: [],
      };
    }

    const release = await this.jobSemaphore.acquire();
    const timeoutMs = this.options.wallTimeoutMs ?? DEFAULT_WALL_TIMEOUT_MS;
    const started = Date.now();
    try {
      return await this.withTempWorkspace(
        source,
        params,
        async ({ dir, sourcePath, paramsPath }) => {
          const smtPath = join(dir, "query.smt2");
          const smtRes = await this.runExec(
            status.pruvBin,
            ["smt", sourcePath, "--params", paramsPath, "--out", smtPath],
            timeoutMs,
          );
          if (smtRes.exitCode !== 0) {
            return {
              ok: false as const,
              error: smtRes.timedOut
                ? "SMT generation timed out"
                : "Cannot verify: compile/SMT error",
              diagnostics: parsePruvDiagnostics(smtRes.stderr),
              durationMs: Date.now() - started,
              rawOutput: smtRes.stderr || smtRes.stdout,
            };
          }

          const smtQuery = await readFile(smtPath, "utf8");
          const releaseZ3 = await this.z3Semaphore.acquire();
          let z3Res: Awaited<ReturnType<PruvRunner["runZ3WithModel"]>>;
          try {
            z3Res = await this.runZ3WithModel(
              status.z3Bin,
              smtQuery,
              timeoutMs,
            );
          } finally {
            releaseZ3();
          }
          const durationMs = Date.now() - started;

          if (z3Res.timedOut) {
            return {
              ok: false as const,
              error: "Z3 verification timed out",
              diagnostics: [
                {
                  line: null,
                  column: null,
                  message: "Z3 solver wall limit exceeded",
                },
              ],
              durationMs,
              rawOutput: z3Res.rawStderr || z3Res.rawStdout,
            };
          }

          const [q1, q2] = z3Res.verdicts;
          if (q1 === "sat" && q2 === "unsat") {
            return {
              ok: true as const,
              feasible: true,
              verified: true,
              verdict: "Verified" as const,
              query1: q1,
              query2: q2,
              counterexample: null,
              rawModel: null,
              smt: smtQuery,
              durationMs,
              rawOutput: z3Res.rawStdout.trim(),
            };
          }
          if (q1 === "sat" && q2 === "sat") {
            const counterexample = z3Res.modelText
              ? parseZ3Model(z3Res.modelText)
              : null;
            return {
              ok: true as const,
              feasible: true,
              verified: false,
              verdict: "Counterexample" as const,
              query1: q1,
              query2: q2,
              counterexample,
              rawModel: z3Res.modelText,
              smt: smtQuery,
              durationMs,
              rawOutput: z3Res.rawStdout.trim(),
            };
          }
          if (q1 === "unsat" && q2 === "unsat") {
            return {
              ok: true as const,
              feasible: false,
              verified: false,
              verdict: "Infeasible" as const,
              query1: q1,
              query2: q2,
              counterexample: null,
              rawModel: null,
              smt: smtQuery,
              durationMs,
              rawOutput: z3Res.rawStdout.trim(),
            };
          }

          return {
            ok: false as const,
            error: "Z3 did not return conclusive results for both queries",
            diagnostics: [
              {
                line: null,
                column: null,
                message:
                  z3Res.rawStderr.trim() ||
                  `Unexpected Z3 output: ${z3Res.rawStdout.trim()}`,
              },
            ],
            durationMs,
            rawOutput: `${z3Res.rawStdout}\n${z3Res.rawStderr}`.trim(),
          };
        },
      );
    } finally {
      release();
    }
  }
}
