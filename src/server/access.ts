import { randomUUID } from "node:crypto";
import { AEP_ERROR_CODES, AepError } from "../core/errors.js";
import { isPathWithin, matchesTypePattern } from "../core/path.js";
import type {
  AccessCheckParams,
  AccessCheckResult,
  AccessGetPolicyParams,
  AccessGetPolicyResult,
  AccessInvalidatedParams,
  AccessListApprovalsParams,
  AccessListApprovalsResult,
  AccessPatchRulesParams,
  AccessPatchRulesResult,
  AccessResolveBatchParams,
  AccessResolveBatchResult,
  AccessResolveParams,
  AccessResolveResult,
  AccessRule,
  AccessSetPolicyParams,
  AccessSetPolicyResult,
  ApprovalRequestParams,
  ApprovalResolveParams,
  ApprovalResolveResult,
  ApprovalSummary,
  ElevationSpec,
  Locality,
  NodeKind,
  Path,
  PrincipalDescriptor,
  PriorNode,
  RouteKind,
  SessionRole,
  SideEffect,
  TypeTag,
} from "../core/types.js";

export type RemoteAccessResolver = (
  ctx: AccessResolveParams,
) => Promise<AccessResolveResult> | AccessResolveResult;

export interface AccessControlOptions {
  mode?: "none" | "local-static" | "external" | "aep-access";
  failClosed?: boolean;
  cacheTtlMs?: number;
  rules?: AccessRule[];
  remoteResolver?: RemoteAccessResolver;
  onInvalidated?: (ev: AccessInvalidatedParams) => Promise<void> | void;
}

interface CacheEntry {
  result: AccessResolveResult;
  expiresAtMs: number;
}

interface PendingApproval {
  summary: ApprovalSummary;
  request: ApprovalRequestParams;
  resolve: (result: ApprovalResolveResult) => void;
  reject: (err: Error) => void;
  timer?: ReturnType<typeof setTimeout>;
}

function matchWildcard(pattern: string, value: string): boolean {
  if (pattern === "*") {
    return true;
  }
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  return new RegExp(`^${escaped}$`).test(value);
}

function matchAccessPath(pattern: string, targetPath: Path): { matched: boolean; score: number } {
  if (pattern === "/**" || pattern === "/*") {
    return { matched: true, score: pattern === "/**" ? 1 : 2 };
  }
  if (pattern.endsWith("/**")) {
    const prefix = pattern.slice(0, -3) || "/";
    if (isPathWithin(targetPath, prefix)) {
      return { matched: true, score: prefix.length * 10 + 1 };
    }
    return { matched: false, score: 0 };
  }
  if (pattern.endsWith("/*")) {
    const prefix = pattern.slice(0, -2) || "/";
    if (targetPath !== prefix && isPathWithin(targetPath, prefix)) {
      const rest = prefix === "/" ? targetPath.slice(1) : targetPath.slice(prefix.length + 1);
      if (!rest.includes("/")) {
        return { matched: true, score: prefix.length * 10 + 2 };
      }
    }
    return { matched: false, score: 0 };
  }
  if (pattern === targetPath) {
    return { matched: true, score: pattern.length * 10 + 5 };
  }
  return { matched: false, score: 0 };
}

function matchRule(
  rule: AccessRule,
  ctx: AccessResolveParams,
): { matched: boolean; pathScore: number } {
  if (rule.subjects && rule.subjects.length > 0) {
    const principal = ctx.principal;
    if (!principal) {
      return { matched: false, pathScore: 0 };
    }
    const subOk = rule.subjects.some((sub) => {
      if (sub.kind !== undefined && sub.kind !== principal.kind) {
        return false;
      }
      if (sub.idPattern !== undefined && !matchWildcard(sub.idPattern, principal.id)) {
        return false;
      }
      return true;
    });
    if (!subOk) {
      return { matched: false, pathScore: 0 };
    }
  }

  if (rule.lineage) {
    const hops = new Set<string>();
    for (const h of ctx.priorNodes ?? []) {
      hops.add(h.hopId);
      if (h.providerId) hops.add(h.providerId);
    }
    if (rule.lineage.requireHops && !rule.lineage.requireHops.every((req) => hops.has(req))) {
      return { matched: false, pathScore: 0 };
    }
    if (rule.lineage.forbidHops && rule.lineage.forbidHops.some((bad) => hops.has(bad))) {
      return { matched: false, pathScore: 0 };
    }
  }

  let bestPathScore = 1;
  if (rule.paths && rule.paths.length > 0) {
    let anyPath = false;
    bestPathScore = 0;
    for (const p of rule.paths) {
      const res = matchAccessPath(p, ctx.targetPath);
      if (res.matched && res.score > bestPathScore) {
        anyPath = true;
        bestPathScore = res.score;
      }
    }
    if (!anyPath) {
      return { matched: false, pathScore: 0 };
    }
  }

  if (rule.kinds && rule.kinds.length > 0) {
    if (!ctx.nodeKind || !rule.kinds.includes(ctx.nodeKind)) {
      return { matched: false, pathScore: 0 };
    }
  }

  if (rule.types && rule.types.length > 0) {
    if (!ctx.nodeType || !rule.types.some((pat) => matchesTypePattern(ctx.nodeType, pat))) {
      return { matched: false, pathScore: 0 };
    }
  }

  if (rule.locality !== undefined && ctx.locality !== rule.locality) {
    return { matched: false, pathScore: 0 };
  }

  if (rule.operations && rule.operations.length > 0) {
    if (!rule.operations.includes(ctx.operation) && !rule.operations.includes("*")) {
      return { matched: false, pathScore: 0 };
    }
  }

  if (rule.sideEffects && rule.sideEffects.length > 0) {
    if (!rule.sideEffects.includes(ctx.sideEffects)) {
      return { matched: false, pathScore: 0 };
    }
  }

  return { matched: true, pathScore: bestPathScore };
}

function checkDelegationCaveats(
  principal: PrincipalDescriptor | undefined,
  ctx: AccessResolveParams,
): boolean {
  const caveats = principal?.effectiveCaveats;
  if (!caveats) {
    return true;
  }
  const allowedPaths = caveats["allowedPaths"];
  if (Array.isArray(allowedPaths) && allowedPaths.length > 0) {
    const ok = allowedPaths.some(
      (p) => typeof p === "string" && (isPathWithin(ctx.targetPath, p) || matchAccessPath(p, ctx.targetPath).matched),
    );
    if (!ok) return false;
  }
  const allowedTypes = caveats["allowedTypes"];
  if (Array.isArray(allowedTypes) && allowedTypes.length > 0 && ctx.nodeType) {
    const ok = allowedTypes.some((t) => typeof t === "string" && matchesTypePattern(ctx.nodeType, t));
    if (!ok) return false;
  }
  const allowedSideEffects = caveats["allowedSideEffects"];
  if (Array.isArray(allowedSideEffects) && allowedSideEffects.length > 0) {
    if (!allowedSideEffects.includes(ctx.sideEffects)) {
      return false;
    }
  }
  return true;
}

export class AccessControlManager {
  readonly mode: "none" | "local-static" | "external" | "aep-access";
  readonly failClosed: boolean;
  private readonly cacheTtlMs: number;
  private readonly remoteResolver?: RemoteAccessResolver;
  private readonly onInvalidated?: (ev: AccessInvalidatedParams) => Promise<void> | void;
  private rules: AccessRule[];
  private policyRevision = 1;
  private readonly cache = new Map<string, CacheEntry>();
  private readonly approvals = new Map<string, ApprovalSummary>();
  private readonly pendingApprovals = new Map<string, PendingApproval>();

  constructor(options: AccessControlOptions = {}) {
    this.mode = options.mode ?? "none";
    this.failClosed = options.failClosed ?? true;
    this.cacheTtlMs = options.cacheTtlMs ?? 0;
    this.rules = options.rules ? structuredClone(options.rules) : [];
    this.remoteResolver = options.remoteResolver;
    this.onInvalidated = options.onInvalidated;
  }

  isEnforcing(): boolean {
    return this.mode !== "none";
  }

  private cacheKey(ctx: AccessResolveParams): string {
    return JSON.stringify([
      ctx.principal?.id ?? "",
      ctx.sessionRole,
      ctx.routeTarget ?? "upstream",
      ctx.targetPath,
      ctx.nodeKind ?? "",
      ctx.nodeType ?? "",
      ctx.locality ?? "",
      ctx.operation,
      ctx.sideEffects,
      (ctx.priorNodes ?? []).map((h) => h.hopId),
    ]);
  }

  async invalidateCache(params: AccessInvalidatedParams = { all: true }): Promise<void> {
    if (params.all || (!params.paths && !params.principals)) {
      this.cache.clear();
    } else {
      for (const key of [...this.cache.keys()]) {
        const [principalId, , , path] = JSON.parse(key) as [string, string, string, string];
        const pathMatch = params.paths?.some((p) => isPathWithin(path, p)) ?? false;
        const principalMatch = params.principals?.includes(principalId) ?? false;
        if (pathMatch || principalMatch) {
          this.cache.delete(key);
        }
      }
    }
    await this.onInvalidated?.(params);
  }

  evaluateLocal(ctx: AccessResolveParams): AccessResolveResult {
    if (ctx.sessionRole === "observer" && ctx.sideEffects === "write") {
      return { effect: "deny", ruleId: "builtin:observer-clamp" };
    }
    if (!checkDelegationCaveats(ctx.principal, ctx)) {
      return { effect: "deny", ruleId: "builtin:delegation-caveat" };
    }
    if (this.mode === "none" && this.rules.length === 0) {
      return { effect: "allow" };
    }

    const matched: Array<{ rule: AccessRule; score: number }> = [];
    for (const rule of this.rules) {
      const res = matchRule(rule, ctx);
      if (res.matched) {
        matched.push({ rule, score: res.pathScore });
      }
    }

    const explicitDeny = matched.find((m) => m.rule.effect === "deny");
    if (explicitDeny) {
      return { effect: "deny", ruleId: explicitDeny.rule.id };
    }

    if (matched.length === 0) {
      return { effect: "deny", ruleId: "builtin:default-deny" };
    }

    matched.sort((a, b) => {
      if (b.score !== a.score) {
        return b.score - a.score;
      }
      return (b.rule.priority ?? 0) - (a.rule.priority ?? 0);
    });

    const winner = matched[0]!.rule;
    return {
      effect: winner.effect,
      ruleId: winner.id,
      ...(winner.elevation !== undefined ? { elevation: structuredClone(winner.elevation) } : {}),
    };
  }

  async resolve(ctx: AccessResolveParams): Promise<AccessResolveResult> {
    if (ctx.sessionRole === "observer" && ctx.sideEffects === "write") {
      return { effect: "deny", ruleId: "builtin:observer-clamp" };
    }
    if (!checkDelegationCaveats(ctx.principal, ctx)) {
      return { effect: "deny", ruleId: "builtin:delegation-caveat" };
    }
    if (this.mode === "none") {
      return { effect: "allow" };
    }

    if (this.mode === "external" || (this.mode === "aep-access" && this.remoteResolver)) {
      const key = this.cacheKey(ctx);
      if (this.cacheTtlMs > 0) {
        const cached = this.cache.get(key);
        if (cached && cached.expiresAtMs > Date.now()) {
          return structuredClone(cached.result);
        }
      }
      if (!this.remoteResolver) {
        if (this.failClosed) {
          throw new AepError(
            AEP_ERROR_CODES.AUTHORIZATION_HOOK_UNAVAILABLE,
            "External authorization hook is not configured or unreachable",
          );
        }
        return { effect: "allow" };
      }
      try {
        const result = await this.remoteResolver(ctx);
        const ttl = result.ttlMs ?? this.cacheTtlMs;
        if (ttl > 0) {
          this.cache.set(key, {
            result: structuredClone(result),
            expiresAtMs: Date.now() + ttl,
          });
        }
        return result;
      } catch (err) {
        if (err instanceof AepError && err.code === AEP_ERROR_CODES.ACCESS_DENIED) {
          return { effect: "deny" };
        }
        if (this.failClosed) {
          throw new AepError(
            AEP_ERROR_CODES.AUTHORIZATION_HOOK_UNAVAILABLE,
            `Authorization hook unavailable: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
        return { effect: "allow" };
      }
    }

    return this.evaluateLocal(ctx);
  }

  async resolveBatch(params: AccessResolveBatchParams): Promise<AccessResolveBatchResult> {
    const results: AccessResolveBatchResult["results"] = [];
    for (const item of params.items) {
      const res = await this.resolve({
        principal: params.context.principal,
        sessionRole: params.context.sessionRole,
        priorNodes: params.context.priorNodes,
        targetPath: item.targetPath,
        nodeKind: item.nodeKind,
        nodeType: item.nodeType,
        operation: item.operation,
        sideEffects: item.sideEffects,
      });
      results.push({
        effect: res.effect,
        ...(res.ruleId !== undefined ? { ruleId: res.ruleId } : {}),
        ...(res.elevation !== undefined ? { elevation: res.elevation } : {}),
      });
    }
    return {
      results,
      ...(this.cacheTtlMs > 0 ? { ttlMs: this.cacheTtlMs } : {}),
    };
  }

  async check(
    params: AccessCheckParams,
    context: {
      principal?: PrincipalDescriptor;
      sessionRole: SessionRole;
      priorNodes?: PriorNode[];
      routeTarget?: RouteKind;
      lookupNodeMeta: (path: Path) => { kind?: NodeKind; type?: TypeTag; locality?: Locality } | undefined;
    },
  ): Promise<AccessCheckResult> {
    const results: AccessCheckResult["results"] = [];
    for (const item of params.items) {
      const meta = context.lookupNodeMeta(item.path);
      const sideEffects: SideEffect = item.sideEffects ?? "read";
      const res = await this.resolve({
        principal: context.principal,
        sessionRole: context.sessionRole,
        priorNodes: context.priorNodes,
        routeTarget: context.routeTarget,
        targetPath: item.path,
        nodeKind: meta?.kind,
        nodeType: meta?.type,
        locality: meta?.locality,
        operation: item.operation,
        sideEffects,
      });
      results.push({
        path: item.path,
        operation: item.operation,
        effect: res.effect,
        ...(res.ruleId !== undefined ? { ruleId: res.ruleId } : {}),
        ...(res.elevation !== undefined ? { elevation: res.elevation } : {}),
      });
    }
    return { results };
  }

  getPolicy(_params?: AccessGetPolicyParams): AccessGetPolicyResult {
    return {
      revision: this.policyRevision,
      rules: structuredClone(this.rules),
    };
  }

  async setPolicy(params: AccessSetPolicyParams): Promise<AccessSetPolicyResult> {
    if (params.expectedRevision !== undefined && params.expectedRevision !== this.policyRevision) {
      throw new AepError(
        AEP_ERROR_CODES.REVISION_CONFLICT,
        `Policy revision conflict: expected ${params.expectedRevision}, actual ${this.policyRevision}`,
      );
    }
    this.rules = structuredClone(params.rules);
    this.policyRevision += 1;
    await this.invalidateCache({ all: true });
    return {
      revision: this.policyRevision,
      ruleCount: this.rules.length,
    };
  }

  async patchRules(params: AccessPatchRulesParams): Promise<AccessPatchRulesResult> {
    if (params.expectedRevision !== undefined && params.expectedRevision !== this.policyRevision) {
      throw new AepError(
        AEP_ERROR_CODES.REVISION_CONFLICT,
        `Policy revision conflict: expected ${params.expectedRevision}, actual ${this.policyRevision}`,
      );
    }
    const next = [...this.rules];
    if (params.removeIds && params.removeIds.length > 0) {
      const removeSet = new Set(params.removeIds);
      for (let i = next.length - 1; i >= 0; i -= 1) {
        if (removeSet.has(next[i]!.id)) {
          next.splice(i, 1);
        }
      }
    }
    if (params.upsert) {
      for (const rule of params.upsert) {
        const idx = next.findIndex((r) => r.id === rule.id);
        if (idx >= 0) {
          next[idx] = structuredClone(rule);
        } else {
          next.push(structuredClone(rule));
        }
      }
    }
    this.rules = next;
    this.policyRevision += 1;
    await this.invalidateCache({ all: true });
    return { revision: this.policyRevision };
  }

  registerApprovalPending(
    request: Omit<ApprovalRequestParams, "approvalId" | "expiresAt"> & {
      approvalId?: string;
      expiresAt?: string;
      timeoutMs?: number;
    },
  ): {
    approvalId: string;
    request: ApprovalRequestParams;
    promise: Promise<ApprovalResolveResult>;
  } {
    const approvalId = request.approvalId ?? `apr-${randomUUID()}`;
    const timeoutMs = request.timeoutMs ?? 120_000;
    const nowMs = Date.now();
    const expiresAt = request.expiresAt ?? new Date(nowMs + timeoutMs).toISOString();
    const fullRequest: ApprovalRequestParams = {
      approvalId,
      ...(request.challengeId !== undefined ? { challengeId: request.challengeId } : {}),
      ...(request.principal !== undefined ? { principal: request.principal } : {}),
      ...(request.priorNodes !== undefined ? { priorNodes: request.priorNodes } : {}),
      targetPath: request.targetPath,
      operation: request.operation,
      reason: request.reason,
      ...(request.riskLevel !== undefined ? { riskLevel: request.riskLevel } : {}),
      ...(request.preview !== undefined ? { preview: request.preview } : {}),
      expiresAt,
    };
    const summary: ApprovalSummary = {
      approvalId,
      status: "pending",
      targetPath: request.targetPath,
      operation: request.operation,
      reason: request.reason,
      ...(request.riskLevel !== undefined ? { riskLevel: request.riskLevel } : {}),
      createdAt: new Date(nowMs).toISOString(),
      expiresAt,
    };
    this.approvals.set(approvalId, summary);

    const promise = new Promise<ApprovalResolveResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        const pending = this.pendingApprovals.get(approvalId);
        if (!pending) {
          return;
        }
        this.pendingApprovals.delete(approvalId);
        pending.summary.status = "expired";
        reject(
          new AepError(
            AEP_ERROR_CODES.APPROVAL_TIMEOUT,
            `Approval request "${approvalId}" timed out`,
          ),
        );
      }, Math.max(10, timeoutMs));

      this.pendingApprovals.set(approvalId, {
        summary,
        request: fullRequest,
        resolve,
        reject,
        timer,
      });
    });

    return { approvalId, request: fullRequest, promise };
  }

  resolveApproval(params: ApprovalResolveParams): ApprovalResolveResult {
    const pending = this.pendingApprovals.get(params.approvalId);
    if (!pending) {
      throw new AepError(
        AEP_ERROR_CODES.INVALID_PARAMS,
        `Pending approval "${params.approvalId}" not found or already resolved`,
      );
    }
    this.pendingApprovals.delete(params.approvalId);
    if (pending.timer) {
      clearTimeout(pending.timer);
    }
    pending.summary.status = params.decision;
    const result: ApprovalResolveResult = {
      approvalId: params.approvalId,
      decision: params.decision,
      resolved: true,
    };
    if (params.decision === "denied") {
      pending.reject(
        new AepError(
          AEP_ERROR_CODES.APPROVAL_DENIED,
          params.comment ?? `Approval "${params.approvalId}" denied`,
        ),
      );
    } else {
      pending.resolve(result);
    }
    return result;
  }

  expireApproval(approvalId: string): void {
    const pending = this.pendingApprovals.get(approvalId);
    if (!pending) {
      return;
    }
    this.pendingApprovals.delete(approvalId);
    if (pending.timer) {
      clearTimeout(pending.timer);
    }
    pending.summary.status = "expired";
  }

  listApprovals(params?: AccessListApprovalsParams): AccessListApprovalsResult {
    const list = [...this.approvals.values()].filter(
      (a) => !params?.status || a.status === params.status,
    );
    return { approvals: structuredClone(list) };
  }
}

export type { ElevationSpec };
