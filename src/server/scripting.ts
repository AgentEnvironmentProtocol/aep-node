import { randomUUID } from "node:crypto";
import vm from "node:vm";
import { AEP_ERROR_CODES, AepError } from "../core/errors.js";
import { isPathWithin, isValidNamespacedIdent, isValidPath } from "../core/path.js";
import type {
  AepValue,
  MethodDecl,
  Path,
  RenderSettings,
  ScriptCapabilities,
  ScriptDefineMethodParams,
  ScriptDefineMethodResult,
  ScriptEngine,
  ScriptExecParams,
  ScriptExecResult,
  ScriptLimits,
  ScriptListMethodsParams,
  ScriptListMethodsResult,
  ScriptMethodSummary,
  ScriptRemoveMethodParams,
  ScriptRemoveMethodResult,
  SideEffect,
  TreeQueryParams,
} from "../core/types.js";

export interface ScriptHostAbi {
  get(path: Path): Promise<unknown>;
  query(params: TreeQueryParams): Promise<unknown>;
  invoke(path: Path, method: string, params?: unknown): Promise<unknown>;
  getBinary(refOrPath: string, params?: unknown): Promise<unknown>;
  putBinary(path: Path, bytes: Uint8Array, opts?: Record<string, unknown>): Promise<unknown>;
  render(path: Path, settings?: RenderSettings): Promise<unknown>;
  channelOpen(path: Path): Promise<unknown>;
  channelSample(path: Path, offset: number, unit?: string): Promise<unknown>;
  channelSend(subscriptionId: string, payload: Uint8Array | Record<string, unknown>): Promise<unknown>;
}

export interface ScriptRuntimeOptions {
  enabled?: boolean;
  allowServerExecution?: boolean;
  allowClientExecution?: boolean;
  engines?: ScriptEngine[];
  limits?: {
    maxMemoryBytes?: number;
    maxFuel?: number;
    timeoutMs?: number;
    maxConcurrent?: number;
  };
}

export interface DefinedScriptMethod {
  targetPath: Path;
  methodName: string;
  description?: string;
  inputSchema?: Record<string, AepValue>;
  outputSchema?: Record<string, AepValue>;
  sideEffects: SideEffect;
  engine: ScriptEngine;
  code: Uint8Array | string;
  capabilities: ScriptCapabilities;
  limits?: ScriptLimits;
  scope: "session" | "persistent";
  sessionId?: string;
  expiresAtMs?: number;
  expiresAt?: string;
}

const DEFAULT_MAX_MEMORY_BYTES = 16 * 1024 * 1024;
const DEFAULT_MAX_FUEL = 2_000_000;
const DEFAULT_TIMEOUT_MS = 3_000;
const DEFAULT_MAX_CALLS = 100;

function validateCapabilities(cap: ScriptCapabilities | undefined): void {
  if (!cap || !Array.isArray(cap.allowedPaths) || !Array.isArray(cap.allowedSideEffects)) {
    throw new AepError(
      AEP_ERROR_CODES.INVALID_PARAMS,
      "ScriptCapabilities requires allowedPaths and allowedSideEffects arrays",
    );
  }
  for (const p of cap.allowedPaths) {
    if (!isValidPath(p)) {
      throw new AepError(AEP_ERROR_CODES.INVALID_PATH, `Invalid allowedPath "${p}"`);
    }
  }
}

export class ScriptRuntimeManager {
  private readonly enabled: boolean;
  private readonly allowServerExecution: boolean;
  private readonly allowClientExecution: boolean;
  private readonly allowedEngines: Set<ScriptEngine>;
  private readonly defaultLimits: Required<NonNullable<ScriptRuntimeOptions["limits"]>>;
  private readonly definedMethods = new Map<string, DefinedScriptMethod>();
  private activeExecutions = 0;

  constructor(options: ScriptRuntimeOptions = {}) {
    this.enabled = options.enabled ?? true;
    this.allowServerExecution = options.allowServerExecution ?? true;
    this.allowClientExecution = options.allowClientExecution ?? false;
    this.allowedEngines = new Set(options.engines ?? ["wasm", "js"]);
    this.defaultLimits = {
      maxMemoryBytes: options.limits?.maxMemoryBytes ?? DEFAULT_MAX_MEMORY_BYTES,
      maxFuel: options.limits?.maxFuel ?? DEFAULT_MAX_FUEL,
      timeoutMs: options.limits?.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      maxConcurrent: options.limits?.maxConcurrent ?? 4,
    };
  }

  get isEnabled(): boolean {
    return this.enabled;
  }

  get canRunOnServer(): boolean {
    return this.enabled && this.allowServerExecution;
  }

  get canRunOnClient(): boolean {
    return this.enabled && this.allowClientExecution;
  }

  supportsEngine(engine: ScriptEngine): boolean {
    return this.allowedEngines.has(engine);
  }

  private assertAllowedEngine(engine: ScriptEngine): void {
    if (!this.allowedEngines.has(engine)) {
      throw new AepError(
        AEP_ERROR_CODES.UNSUPPORTED_CAPABILITY,
        `Script engine "${engine}" is disabled`,
      );
    }
  }

  private assertPathCapability(caps: ScriptCapabilities, targetPath: Path): void {
    if (!caps.allowedPaths.some((allowed) => isPathWithin(targetPath, allowed))) {
      throw new AepError(
        AEP_ERROR_CODES.SCRIPT_SANDBOX_VIOLATION,
        `Script attempted out-of-scope access to path "${targetPath}"`,
      );
    }
  }

  private assertSideEffectCapability(caps: ScriptCapabilities, sideEffect: SideEffect): void {
    if (!caps.allowedSideEffects.includes(sideEffect)) {
      throw new AepError(
        AEP_ERROR_CODES.SCRIPT_SANDBOX_VIOLATION,
        `Script attempted disallowed sideEffect "${sideEffect}"`,
      );
    }
  }

  async exec(
    params: ScriptExecParams,
    hostAbi: ScriptHostAbi,
    options?: { isClient?: boolean },
  ): Promise<ScriptExecResult> {
    if (!this.enabled) {
      throw new AepError(AEP_ERROR_CODES.UNSUPPORTED_PROTOCOL, "aep-script is disabled");
    }
    if (options?.isClient && !this.allowClientExecution) {
      throw new AepError(
        AEP_ERROR_CODES.SCRIPT_SANDBOX_VIOLATION,
        "Client-side script execution is disabled (allowClientExecution=false)",
      );
    }
    if (!options?.isClient && !this.allowServerExecution) {
      throw new AepError(
        AEP_ERROR_CODES.SCRIPT_SANDBOX_VIOLATION,
        "Server-side script execution is disabled",
      );
    }
    if (!params || (params.engine !== "js" && params.engine !== "wasm")) {
      throw new AepError(
        AEP_ERROR_CODES.INVALID_PARAMS,
        `Invalid script engine "${String(params?.engine)}"`,
      );
    }
    this.assertAllowedEngine(params.engine);
    validateCapabilities(params.capabilities);

    if (this.activeExecutions >= this.defaultLimits.maxConcurrent) {
      throw new AepError(
        AEP_ERROR_CODES.SCRIPT_LIMIT_EXCEEDED,
        "Maximum concurrent script executions reached",
      );
    }

    const maxCalls = params.capabilities.maxCalls ?? DEFAULT_MAX_CALLS;
    const timeoutMs = Math.min(
      params.limits?.timeoutMs ?? this.defaultLimits.timeoutMs,
      this.defaultLimits.timeoutMs,
    );
    const maxMemoryBytes = Math.min(
      params.limits?.maxMemoryBytes ?? this.defaultLimits.maxMemoryBytes,
      this.defaultLimits.maxMemoryBytes,
    );
    const maxFuel = Math.min(
      params.limits?.maxFuel ?? this.defaultLimits.maxFuel,
      this.defaultLimits.maxFuel,
    );

    let hostCallCount = 0;
    const trackHostCall = () => {
      hostCallCount += 1;
      if (hostCallCount > maxCalls) {
        throw new AepError(
          AEP_ERROR_CODES.SCRIPT_LIMIT_EXCEEDED,
          `Script exceeded maxCalls limit (${maxCalls})`,
        );
      }
    };

    const startedAt = Date.now();
    this.activeExecutions += 1;

    try {
      if (params.engine === "js") {
        if (typeof params.code !== "string") {
          throw new AepError(
            AEP_ERROR_CODES.SCRIPT_COMPILATION_ERROR,
            'JS script requires string source in "code"',
          );
        }

        const safeAep = Object.freeze({
          get: async (path: Path) => {
            trackHostCall();
            this.assertPathCapability(params.capabilities, path);
            this.assertSideEffectCapability(params.capabilities, "read");
            return await hostAbi.get(path);
          },
          query: async (q: TreeQueryParams) => {
            trackHostCall();
            this.assertPathCapability(params.capabilities, q.rootPath ?? "/");
            this.assertSideEffectCapability(params.capabilities, "read");
            return await hostAbi.query(q);
          },
          invoke: async (path: Path, method: string, methodParams?: unknown) => {
            trackHostCall();
            this.assertPathCapability(params.capabilities, path);
            const guessedEffect: SideEffect =
              method === "read" || method === "list" || method === "query" ? "read" : "write";
            if (
              !params.capabilities.allowedSideEffects.includes(guessedEffect) &&
              !params.capabilities.allowedSideEffects.includes("write")
            ) {
              if (!params.capabilities.allowedSideEffects.includes("none")) {
                throw new AepError(
                  AEP_ERROR_CODES.SCRIPT_SANDBOX_VIOLATION,
                  `Script lacks sideEffect capability to invoke "${method}"`,
                );
              }
            }
            return await hostAbi.invoke(path, method, methodParams);
          },
          getBinary: async (refOrPath: string, opts?: unknown) => {
            trackHostCall();
            if (refOrPath.startsWith("/")) {
              this.assertPathCapability(params.capabilities, refOrPath);
            }
            this.assertSideEffectCapability(params.capabilities, "read");
            return await hostAbi.getBinary(refOrPath, opts);
          },
          putBinary: async (path: Path, bytes: Uint8Array, opts?: Record<string, unknown>) => {
            trackHostCall();
            this.assertPathCapability(params.capabilities, path);
            this.assertSideEffectCapability(params.capabilities, "write");
            return await hostAbi.putBinary(path, bytes, opts);
          },
          render: async (path: Path, settings?: RenderSettings) => {
            trackHostCall();
            this.assertPathCapability(params.capabilities, path);
            this.assertSideEffectCapability(params.capabilities, "read");
            return await hostAbi.render(path, settings);
          },
          channel: Object.freeze({
            open: async (path: Path) => {
              trackHostCall();
              if (!params.capabilities.allowChannels) {
                throw new AepError(
                  AEP_ERROR_CODES.SCRIPT_SANDBOX_VIOLATION,
                  "Channel access is disallowed by ScriptCapabilities",
                );
              }
              this.assertPathCapability(params.capabilities, path);
              return await hostAbi.channelOpen(path);
            },
            sample: async (path: Path, offset: number, unit?: string) => {
              trackHostCall();
              if (!params.capabilities.allowChannels) {
                throw new AepError(
                  AEP_ERROR_CODES.SCRIPT_SANDBOX_VIOLATION,
                  "Channel access is disallowed by ScriptCapabilities",
                );
              }
              this.assertPathCapability(params.capabilities, path);
              return await hostAbi.channelSample(path, offset, unit);
            },
            send: async (subscriptionId: string, payload: Uint8Array | Record<string, unknown>) => {
              trackHostCall();
              if (!params.capabilities.allowChannels) {
                throw new AepError(
                  AEP_ERROR_CODES.SCRIPT_SANDBOX_VIOLATION,
                  "Channel access is disallowed by ScriptCapabilities",
                );
              }
              this.assertSideEffectCapability(params.capabilities, "write");
              return await hostAbi.channelSend(subscriptionId, payload);
            },
          }),
        });

        const transformedSource = transformJsModuleToFnBody(params.code, params.entry);
        const sandbox = Object.create(null) as Record<string, unknown>;
        sandbox["aep"] = safeAep;
        sandbox["input"] = params.input !== undefined ? structuredClone(params.input) : undefined;
        sandbox["JSON"] = JSON;
        sandbox["Math"] = Math;
        sandbox["Object"] = Object;
        sandbox["Array"] = Array;
        sandbox["String"] = String;
        sandbox["Number"] = Number;
        sandbox["Boolean"] = Boolean;
        sandbox["Uint8Array"] = Uint8Array;
        sandbox["Promise"] = Promise;
        sandbox["Error"] = Error;

        const context = vm.createContext(sandbox, {
          codeGeneration: { strings: false, wasm: false },
        });

        let compiled: vm.Script;
        try {
          compiled = new vm.Script(transformedSource, {
            filename: `aep-script-${randomUUID()}.js`,
          });
        } catch (err) {
          throw new AepError(
            AEP_ERROR_CODES.SCRIPT_COMPILATION_ERROR,
            `JS compilation failed: ${err instanceof Error ? err.message : String(err)}`,
          );
        }

        let promiseOrValue: unknown;
        try {
          promiseOrValue = compiled.runInContext(context, { timeout: timeoutMs });
        } catch (err) {
          if (err instanceof AepError) throw err;
          const msg = err instanceof Error ? err.message : String(err);
          if (msg.toLowerCase().includes("timed out")) {
            throw new AepError(AEP_ERROR_CODES.SCRIPT_LIMIT_EXCEEDED, msg);
          }
          throw new AepError(AEP_ERROR_CODES.SCRIPT_SANDBOX_VIOLATION, msg);
        }

        const output = await Promise.race([
          Promise.resolve(promiseOrValue),
          new Promise<never>((_, reject) => {
            setTimeout(() => {
              reject(
                new AepError(
                  AEP_ERROR_CODES.SCRIPT_LIMIT_EXCEEDED,
                  `Script execution timed out after ${timeoutMs}ms`,
                ),
              );
            }, timeoutMs);
          }),
        ]);

        return {
          output: (output === undefined ? null : output) as AepValue,
          stats: {
            fuelUsed: Math.min(maxFuel, hostCallCount * 100 + 10),
            durationMs: Date.now() - startedAt,
            hostCallCount,
          },
        };
      }

      // WASM engine
      const bytes =
        params.code instanceof Uint8Array
          ? params.code
          : Buffer.from(params.code, "base64");
      let mod: WebAssembly.Module;
      try {
        mod = await WebAssembly.compile(bytes as unknown as BufferSource);
      } catch (err) {
        throw new AepError(
          AEP_ERROR_CODES.SCRIPT_COMPILATION_ERROR,
          `WASM compilation failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }

      const importsNeeded = WebAssembly.Module.imports(mod);
      if (importsNeeded.length > 0) {
        throw new AepError(
          AEP_ERROR_CODES.SCRIPT_SANDBOX_VIOLATION,
          `WASM module requests disallowed host imports: ${importsNeeded.map((i) => `${i.module}.${i.name}`).join(", ")}`,
        );
      }

      const instance = await WebAssembly.instantiate(mod, {});
      const mem = instance.exports["memory"];
      if (mem instanceof WebAssembly.Memory && mem.buffer.byteLength > maxMemoryBytes) {
        throw new AepError(
          AEP_ERROR_CODES.SCRIPT_LIMIT_EXCEEDED,
          `WASM memory (${mem.buffer.byteLength} bytes) exceeds maxMemoryBytes (${maxMemoryBytes})`,
        );
      }

      const entryName = params.entry ?? "run";
      const fn =
        typeof instance.exports[entryName] === "function"
          ? (instance.exports[entryName] as (...args: number[]) => unknown)
          : typeof instance.exports["default"] === "function"
            ? (instance.exports["default"] as (...args: number[]) => unknown)
            : undefined;
      if (!fn) {
        throw new AepError(
          AEP_ERROR_CODES.SCRIPT_COMPILATION_ERROR,
          `WASM module missing entrypoint "${entryName}"`,
        );
      }

      const arg = typeof params.input === "number" ? params.input : 0;
      const result = fn(arg);
      return {
        output: (result === undefined ? null : result) as AepValue,
        stats: {
          fuelUsed: 1,
          durationMs: Date.now() - startedAt,
          hostCallCount,
        },
      };
    } finally {
      this.activeExecutions -= 1;
    }
  }

  defineMethod(
    params: ScriptDefineMethodParams,
    sessionId?: string,
  ): { result: ScriptDefineMethodResult; methodDecl: MethodDecl } {
    if (!this.enabled) {
      throw new AepError(AEP_ERROR_CODES.UNSUPPORTED_PROTOCOL, "aep-script is disabled");
    }
    if (!isValidPath(params.targetPath) || params.targetPath === "/") {
      throw new AepError(AEP_ERROR_CODES.INVALID_PATH, `Invalid targetPath "${params.targetPath}"`);
    }
    if (!isValidNamespacedIdent(params.methodName)) {
      throw new AepError(AEP_ERROR_CODES.INVALID_PARAMS, `Invalid methodName "${params.methodName}"`);
    }
    this.assertAllowedEngine(params.engine);
    validateCapabilities(params.capabilities);

    const scope = params.scope ?? "persistent";
    const expiresAtMs = params.ttlMs !== undefined ? Date.now() + params.ttlMs : undefined;
    const expiresAt = expiresAtMs !== undefined ? new Date(expiresAtMs).toISOString() : undefined;

    const entry: DefinedScriptMethod = {
      targetPath: params.targetPath,
      methodName: params.methodName,
      ...(params.description !== undefined ? { description: params.description } : {}),
      ...(params.inputSchema !== undefined ? { inputSchema: params.inputSchema } : {}),
      ...(params.outputSchema !== undefined ? { outputSchema: params.outputSchema } : {}),
      sideEffects: params.sideEffects,
      engine: params.engine,
      code: params.code,
      capabilities: structuredClone(params.capabilities),
      ...(params.limits !== undefined ? { limits: structuredClone(params.limits) } : {}),
      scope,
      ...(scope === "session" && sessionId !== undefined ? { sessionId } : {}),
      ...(expiresAtMs !== undefined ? { expiresAtMs } : {}),
      ...(expiresAt !== undefined ? { expiresAt } : {}),
    };

    this.definedMethods.set(`${params.targetPath}::${params.methodName}`, entry);
    const methodDecl: MethodDecl = {
      name: params.methodName,
      ...(params.description !== undefined ? { description: params.description } : {}),
      ...(params.inputSchema !== undefined ? { inputSchema: params.inputSchema } : {}),
      ...(params.outputSchema !== undefined ? { outputSchema: params.outputSchema } : {}),
      sideEffects: params.sideEffects,
      meta: {
        "aep.scripted": true,
        "aep.scriptEngine": params.engine,
      },
    };
    return {
      result: {
        targetPath: params.targetPath,
        methodName: params.methodName,
      },
      methodDecl,
    };
  }

  getMethod(targetPath: Path, methodName: string, sessionId?: string): DefinedScriptMethod | undefined {
    const key = `${targetPath}::${methodName}`;
    const entry = this.definedMethods.get(key);
    if (!entry) {
      return undefined;
    }
    if (entry.expiresAtMs !== undefined && entry.expiresAtMs <= Date.now()) {
      this.definedMethods.delete(key);
      return undefined;
    }
    if (entry.scope === "session" && entry.sessionId && entry.sessionId !== sessionId) {
      return undefined;
    }
    return entry;
  }

  removeMethod(params: ScriptRemoveMethodParams): ScriptRemoveMethodResult {
    return {
      removed: this.definedMethods.delete(`${params.targetPath}::${params.methodName}`),
    };
  }

  listMethods(params?: ScriptListMethodsParams, sessionId?: string): ScriptListMethodsResult {
    const now = Date.now();
    const methods: ScriptMethodSummary[] = [];
    for (const [key, entry] of this.definedMethods.entries()) {
      if (entry.expiresAtMs !== undefined && entry.expiresAtMs <= now) {
        this.definedMethods.delete(key);
        continue;
      }
      if (entry.scope === "session" && entry.sessionId && entry.sessionId !== sessionId) {
        continue;
      }
      if (params?.rootPath && !isPathWithin(entry.targetPath, params.rootPath)) {
        continue;
      }
      methods.push({
        targetPath: entry.targetPath,
        methodName: entry.methodName,
        engine: entry.engine,
        scope: entry.scope,
        ...(entry.expiresAt !== undefined ? { expiresAt: entry.expiresAt } : {}),
      });
    }
    return { methods };
  }
}

function transformJsModuleToFnBody(source: string, entryName?: string): string {
  const trimmed = source.trim();
  if (/export\s+default\s+/.test(trimmed)) {
    const replaced = trimmed.replace(/export\s+default\s+/, "const __aepDefault = ");
    return `${replaced}\n__aepDefault({ aep, input });`;
  }
  if (entryName && new RegExp(`function\\s+${entryName}\\s*\\(`).test(trimmed)) {
    return `${trimmed}\n${entryName}({ aep, input });`;
  }
  return `(async () => {\n${trimmed}\n})()`;
}
