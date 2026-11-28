import { AEP_ERROR_CODES, AepError } from "../core/errors.js";
import { splitParentPath } from "../core/path.js";
import {
  buildCapabilities,
  buildProtocols,
  hasProtocol,
  hasProtocolFeature,
} from "../core/profiles.js";
import { synthesizeRenderMinimal } from "../core/render-minimal.js";
import { cloneNode, findNodeInChildren, paginateMatches, querySubtree } from "../core/tree-utils.js";
import {
  AEP_PROTOCOL_VERSION,
  HEAD_KEYS,
  type AccessCheckParams,
  type AccessCheckResult,
  type AccessGetPolicyParams,
  type AccessGetPolicyResult,
  type AccessInvalidatedParams,
  type AccessListApprovalsParams,
  type AccessListApprovalsResult,
  type AccessPatchRulesParams,
  type AccessPatchRulesResult,
  type AccessResolveBatchParams,
  type AccessResolveBatchResult,
  type AccessResolveParams,
  type AccessResolveResult,
  type AccessSetPolicyParams,
  type AccessSetPolicyResult,
  type AepNode,
  type AepValue,
  type ApprovalRequestParams,
  type ApprovalResolveParams,
  type ApprovalResolveResult,
  type BodyChild,
  type CapabilitiesObject,
  type ChannelClosedParams,
  type ChannelCloseResult,
  type ChannelChunkParams,
  type ChannelConfigureParams,
  type ChannelConfigureResult,
  type ChannelOpenParams,
  type ChannelOpenResult,
  type ChannelSampleParams,
  type ChannelSampleResult,
  type ChannelSeekParams,
  type ChannelSeekResult,
  type ChannelSendParams,
  type ChannelSendResult,
  type ClientInfo,
  type ControlEnvelope,
  type DataRenderParams,
  type DataRenderResult,
  type DownstreamExportConfig,
  type GetBinaryOptions,
  type GetBinaryParams,
  type GetBinaryResult,
  type HeadUpdatedParams,
  type IdentityDelegateParams,
  type IdentityDelegateResult,
  type IdentityRevokedParams,
  type IdentityRevokeParams,
  type IdentityRevokeResult,
  type IdentityWhoamiResult,
  type MetaMap,
  type MountAttachedParams,
  type MountDetachedParams,
  type MountStatusChangedParams,
  type NodeAddedParams,
  type NodeEventParams,
  type NodeGetParams,
  type NodeGetResult,
  type NodeInvokeParams,
  type NodeInvokeResult,
  type NodeLoadChildrenParams,
  type NodeLoadChildrenResult,
  type NodeMovedParams,
  type NodeRemovedParams,
  type NodeUpdatedParams,
  type NotificationEnvelope,
  type Path,
  type PeerConnectParams,
  type PeerConnectResult,
  type PriorNode,
  type ProtocolId,
  type ProtocolMap,
  type PutBinaryParams,
  type PutBinaryResult,
  type RenderHitTestParams,
  type RenderHitTestResult,
  type RenderSettings,
  type RequestEnvelope,
  type RouteTarget,
  type ScriptDefineMethodParams,
  type ScriptDefineMethodResult,
  type ScriptExecParams,
  type ScriptExecResult,
  type ScriptListMethodsParams,
  type ScriptListMethodsResult,
  type ScriptRemoveMethodParams,
  type ScriptRemoveMethodResult,
  type SecurityDescriptor,
  type ServerInfo,
  type SessionAcquireLeaseParams,
  type SessionAcquireLeaseResult,
  type SessionAuthenticateParams,
  type SessionAuthenticateResult,
  type SessionAuthExpiringParams,
  type SessionDescriptor,
  type SessionDropElevationResult,
  type SessionElevateParams,
  type SessionElevateResult,
  type SessionElevationUpdatedParams,
  type SessionInitializeParams,
  type SessionInitializeResult,
  type SessionLeaseUpdatedParams,
  type SessionReleaseLeaseResult,
  type SessionResumeParams,
  type SessionResumeResult,
  type SessionRole,
  type SuiteProfileName,
  type TreeGetParams,
  type TreeGetResult,
  type TreeListMountsParams,
  type TreeListMountsResult,
  type TreeMountParams,
  type TreeMountResult,
  type TreeQueryParams,
  type TreeQueryResult,
  type TreeSiblingsParams,
  type TreeSiblingsResult,
  type TreeType,
  type TreeUnmountParams,
  type TreeUnmountResult,
} from "../core/types.js";
import {
  areVersionsSemverCompatible,
  buildSupportedVersionList,
  negotiateProtocolVersion,
  type ProtocolVersionAdapter,
} from "../core/version.js";
import { DataPlaneManager, type ServerChannelHandler, type ServerSessionContext } from "../server/data-plane.js";
import { ScriptRuntimeManager, type ScriptHostAbi, type ScriptRuntimeOptions } from "../server/scripting.js";
import { TreeStore } from "../server/tree-store.js";
import type { Transport } from "../transport/types.js";
import { ClientChannelSubscription } from "./subscription.js";

export interface DownstreamExportOptions extends DownstreamExportConfig {
  body?: BodyChild[];
  head?: MetaMap;
  onInvoke?: (path: Path, method: string, params: unknown) => Promise<unknown> | unknown;
  channelHandlers?: Record<string, ServerChannelHandler>;
  allowedUpstreamPrincipals?: string[];
}

export interface AepClientOptions {
  clientInfo?: ClientInfo;
  supportedVersions?: string[];
  versionAdapters?: ProtocolVersionAdapter[];
  allowCompatibleMinorVersions?: boolean;
  adaptOnUnsupportedVersion?: boolean;
  profile?: SuiteProfileName;
  protocols?: ProtocolMap;
  capabilities?: SuiteProfileName | Partial<CapabilitiesObject>;
  priorNodes?: PriorNode[];
  downstreamExport?: DownstreamExportOptions;
  scripting?: ScriptRuntimeOptions;
  onApprovalRequest?: (
    request: ApprovalRequestParams,
  ) =>
    | Promise<{ decision: "approved" | "denied"; comment?: string; receipt?: string }>
    | { decision: "approved" | "denied"; comment?: string; receipt?: string };
  security?: SecurityDescriptor;
  session?: {
    role?: SessionRole;
    allowDowngradeToObserver?: boolean;
  };
  requestTimeoutMs?: number;
  syncTree?: boolean;
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
  onResult?: (result: unknown) => void;
  timer?: ReturnType<typeof setTimeout>;
}

const DEFAULT_CLIENT_INFO: ClientInfo = {
  name: "aep-node-client",
  version: "0.2.0-beta.0",
};

const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;

export class AepClient {
  private transport: Transport;
  private readonly options: AepClientOptions;
  private readonly requestTimeoutMs: number;
  private readonly syncTree: boolean;
  private readonly configuredSupportedVersions: string[];
  private readonly versionAdapters: ProtocolVersionAdapter[];
  private readonly allowCompatibleMinorVersions: boolean;
  private readonly adaptOnUnsupportedVersion: boolean;
  private readonly scriptRuntime: ScriptRuntimeManager;
  private readonly exportTreeStore?: TreeStore;
  private readonly exportDataPlane?: DataPlaneManager;
  private readonly pendingRequests = new Map<string, PendingRequest>();
  private readonly subscriptions = new Map<string, ClientChannelSubscription>();
  private readonly unsubscribers: Array<() => void> = [];

  private nextRequestSeq = 1;
  private initialized = false;
  private versionNegotiated = false;
  private closed = false;
  private currentProtocolVersion = AEP_PROTOCOL_VERSION;
  private activeAdapter?: ProtocolVersionAdapter;
  private currentServerInfo?: ServerInfo;
  private currentHead: MetaMap = {};
  private currentProtocols: ProtocolMap = {};
  private currentCapabilities?: CapabilitiesObject;
  private currentSession?: SessionDescriptor;
  private currentSecurity?: SecurityDescriptor;
  private currentResumeToken?: string;
  private currentControlSeq = 0;
  private syncedBody?: BodyChild[];

  private readonly headUpdatedHandlers = new Set<(event: HeadUpdatedParams) => void>();
  private readonly nodeAddedHandlers = new Set<(event: NodeAddedParams) => void>();
  private readonly nodeUpdatedHandlers = new Set<(event: NodeUpdatedParams) => void>();
  private readonly nodeMovedHandlers = new Set<(event: NodeMovedParams) => void>();
  private readonly nodeRemovedHandlers = new Set<(event: NodeRemovedParams) => void>();
  private readonly nodeEventHandlers = new Set<(event: NodeEventParams) => void>();
  private readonly authExpiringHandlers = new Set<(event: SessionAuthExpiringParams) => void>();
  private readonly elevationUpdatedHandlers = new Set<
    (event: SessionElevationUpdatedParams) => void
  >();
  private readonly leaseUpdatedHandlers = new Set<(event: SessionLeaseUpdatedParams) => void>();
  private readonly mountAttachedHandlers = new Set<(event: MountAttachedParams) => void>();
  private readonly mountDetachedHandlers = new Set<(event: MountDetachedParams) => void>();
  private readonly mountStatusChangedHandlers = new Set<
    (event: MountStatusChangedParams) => void
  >();
  private readonly approvalRequestHandlers = new Set<(event: ApprovalRequestParams) => void>();
  private readonly identityRevokedHandlers = new Set<(event: IdentityRevokedParams) => void>();
  private readonly accessInvalidatedHandlers = new Set<(event: AccessInvalidatedParams) => void>();
  private readonly channelChunkHandlers = new Set<(event: ChannelChunkParams) => void>();
  private readonly channelClosedHandlers = new Set<(event: ChannelClosedParams) => void>();
  private readonly notificationHandlers = new Set<(envelope: NotificationEnvelope) => void>();
  private readonly closeHandlers = new Set<(error?: Error) => void>();
  private readonly errorHandlers = new Set<(error: Error) => void>();

  constructor(transport: Transport, options: AepClientOptions = {}) {
    this.transport = transport;
    this.options = options;
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.syncTree = Boolean(options.syncTree);
    this.versionAdapters = options.versionAdapters ? [...options.versionAdapters] : [];
    this.allowCompatibleMinorVersions = options.allowCompatibleMinorVersions ?? true;
    this.adaptOnUnsupportedVersion = options.adaptOnUnsupportedVersion ?? true;
    this.configuredSupportedVersions = buildSupportedVersionList(
      options.supportedVersions,
      this.versionAdapters,
    );
    this.currentProtocolVersion = this.configuredSupportedVersions[0] ?? AEP_PROTOCOL_VERSION;
    this.scriptRuntime = new ScriptRuntimeManager({
      enabled: options.scripting?.enabled ?? true,
      allowServerExecution: false,
      allowClientExecution: options.scripting?.allowClientExecution ?? false,
      engines: options.scripting?.engines ?? ["wasm", "js"],
      limits: options.scripting?.limits,
    });

    if (options.downstreamExport?.enabled) {
      const exportHead: MetaMap = {
        ...(options.downstreamExport.head ?? {}),
        ...(options.downstreamExport.treeType
          ? { [HEAD_KEYS.TREE_TYPE]: options.downstreamExport.treeType }
          : {}),
      };
      this.exportTreeStore = new TreeStore(exportHead, options.downstreamExport.body ?? []);
      this.exportDataPlane = new DataPlaneManager(this.exportTreeStore);
      if (options.downstreamExport.channelHandlers) {
        for (const [k, h] of Object.entries(options.downstreamExport.channelHandlers)) {
          this.exportDataPlane.registerChannel(k, h);
        }
      }
    }

    this.attachTransportListeners(transport);
  }

  private attachTransportListeners(transport: Transport): void {
    for (const unsub of this.unsubscribers) {
      unsub();
    }
    this.unsubscribers.length = 0;
    this.transport = transport;

    this.unsubscribers.push(
      transport.onMessage((envelope) => {
        this.handleEnvelope(envelope);
      }),
    );
    this.unsubscribers.push(
      transport.onClose((err) => {
        this.handleTransportClosed(err);
      }),
    );
    this.unsubscribers.push(
      transport.onError((err) => {
        for (const handler of this.errorHandlers) {
          handler(err);
        }
      }),
    );
  }

  static async connect(transport: Transport, options?: AepClientOptions): Promise<AepClient> {
    const client = new AepClient(transport, options);
    await client.initialize();
    return client;
  }

  get isInitialized(): boolean {
    return this.initialized;
  }

  get isClosed(): boolean {
    return this.closed || this.transport.isClosed;
  }

  get protocolVersion(): string {
    return this.currentProtocolVersion;
  }

  get supportedVersions(): string[] {
    return [...this.configuredSupportedVersions];
  }

  get activeVersionAdapter(): ProtocolVersionAdapter | undefined {
    return this.activeAdapter;
  }

  get serverInfo(): ServerInfo | undefined {
    return this.currentServerInfo ? { ...this.currentServerInfo } : undefined;
  }

  get head(): MetaMap {
    return structuredClone(this.currentHead);
  }

  get protocols(): ProtocolMap {
    return structuredClone(this.currentProtocols);
  }

  hasProtocol(id: ProtocolId): boolean {
    return hasProtocol(this.currentProtocols, id);
  }

  hasProtocolFeature(id: ProtocolId, feature: string): boolean {
    return hasProtocolFeature(this.currentProtocols, id, feature);
  }

  get capabilities(): CapabilitiesObject | undefined {
    return this.currentCapabilities ? structuredClone(this.currentCapabilities) : undefined;
  }

  get session(): SessionDescriptor | undefined {
    return this.currentSession ? { ...this.currentSession } : undefined;
  }

  get security(): SecurityDescriptor | undefined {
    return this.currentSecurity ? { ...this.currentSecurity } : undefined;
  }

  get resumeToken(): string | undefined {
    return this.currentResumeToken;
  }

  get lastControlSeq(): number {
    return this.currentControlSeq;
  }

  get cachedBody(): BodyChild[] | undefined {
    return this.syncedBody ? this.syncedBody.map((n) => cloneNode(n)) : undefined;
  }

  reattachTransport(transport: Transport): void {
    this.closed = false;
    this.attachTransportListeners(transport);
  }

  private applyAuthenticatedSessionState(
    head: MetaMap | undefined,
    protocols: ProtocolMap | undefined,
    session: SessionDescriptor | undefined,
    security: SecurityDescriptor,
  ): void {
    if (protocols) {
      this.currentProtocols = structuredClone(protocols);
    }
    if (head) {
      this.currentHead = structuredClone(head);
      const headProtos = head[HEAD_KEYS.PROTOCOLS];
      if (!protocols && headProtos && typeof headProtos === "object" && !Array.isArray(headProtos)) {
        this.currentProtocols = structuredClone(headProtos as unknown as ProtocolMap);
      }
      const headCaps = head[HEAD_KEYS.CAPABILITIES];
      if (headCaps && typeof headCaps === "object" && !Array.isArray(headCaps)) {
        this.currentCapabilities = headCaps as unknown as CapabilitiesObject;
      }
    }
    if (session) {
      this.currentSession = session;
      if (session.resumeToken !== undefined) {
        this.currentResumeToken = session.resumeToken;
      }
    }
    this.currentSecurity = security;
    this.initialized = true;
  }

  async initialize(overrides?: Partial<SessionInitializeParams>): Promise<SessionInitializeResult> {
    const profileName: SuiteProfileName | undefined =
      this.options.profile ??
      (typeof this.options.capabilities === "string" ? this.options.capabilities : undefined);

    const requestedProtocols =
      overrides?.protocols ??
      buildProtocols(this.options.protocols ?? profileName ?? "aep-full", this.options.protocols);

    const requestedCaps =
      overrides?.capabilities ??
      buildCapabilities(this.options.capabilities ?? profileName ?? "aep-full");

    const hasOverrideVersions =
      Array.isArray(overrides?.supportedVersions) && overrides.supportedVersions.length > 0;
    const offeredVersions = hasOverrideVersions
      ? [...overrides!.supportedVersions!]
      : [...this.configuredSupportedVersions];
    const effectiveAdapters = hasOverrideVersions ? undefined : this.versionAdapters;

    this.currentProtocolVersion = offeredVersions[0] ?? AEP_PROTOCOL_VERSION;
    this.activeAdapter = undefined;
    this.versionNegotiated = false;

    const priorNodes = overrides?.priorNodes ?? this.options.priorNodes;
    const downstreamExport: DownstreamExportConfig | undefined =
      overrides?.downstreamExport ??
      (this.options.downstreamExport
        ? {
            enabled: this.options.downstreamExport.enabled,
            ...(this.options.downstreamExport.treeType !== undefined
              ? { treeType: this.options.downstreamExport.treeType }
              : {}),
            ...(this.options.downstreamExport.protocols !== undefined
              ? { protocols: this.options.downstreamExport.protocols }
              : {}),
          }
        : undefined);

    const params: SessionInitializeParams = {
      clientInfo: overrides?.clientInfo ?? this.options.clientInfo ?? { ...DEFAULT_CLIENT_INFO },
      supportedVersions: offeredVersions,
      protocols: requestedProtocols,
      capabilities: requestedCaps,
      ...(priorNodes && priorNodes.length > 0 ? { priorNodes } : {}),
      ...(downstreamExport !== undefined ? { downstreamExport } : {}),
      ...(overrides?.security !== undefined
        ? { security: overrides.security }
        : this.options.security !== undefined
          ? { security: this.options.security }
          : { security: { mode: "unauthenticated", reserved: true } }),
      ...(overrides?.session !== undefined
        ? { session: overrides.session }
        : this.options.session !== undefined
          ? { session: this.options.session }
          : {}),
    };

    let result: SessionInitializeResult;
    try {
      result = (await this.sendRequest("session.initialize", params)) as SessionInitializeResult;
    } catch (err) {
      if (
        err instanceof AepError &&
        err.code === AEP_ERROR_CODES.UNSUPPORTED_VERSION &&
        this.adaptOnUnsupportedVersion &&
        err.data &&
        typeof err.data === "object" &&
        !Array.isArray(err.data)
      ) {
        const rawServerVersions = (err.data as Record<string, unknown>)["supportedVersions"];
        const serverVersions = Array.isArray(rawServerVersions)
          ? rawServerVersions.filter((v): v is string => typeof v === "string" && v.length > 0)
          : [];
        const fallback = negotiateProtocolVersion(serverVersions, {
          supportedVersions: offeredVersions,
          adapters: effectiveAdapters,
          allowCompatibleMinor: this.allowCompatibleMinorVersions,
        });
        if (fallback && !offeredVersions.includes(fallback.selectedVersion)) {
          this.currentProtocolVersion = fallback.selectedVersion;
          result = (await this.sendRequest("session.initialize", {
            ...params,
            supportedVersions: [fallback.selectedVersion],
          })) as SessionInitializeResult;
        } else {
          throw err;
        }
      } else {
        throw err;
      }
    }

    const serverSelected = result.protocolVersion;
    const isAcceptable =
      offeredVersions.includes(serverSelected) ||
      (this.allowCompatibleMinorVersions &&
        offeredVersions.some((v) => areVersionsSemverCompatible(v, serverSelected)));
    if (!isAcceptable) {
      throw new AepError(
        AEP_ERROR_CODES.UNSUPPORTED_VERSION,
        `Server selected unsupported protocolVersion "${serverSelected}"`,
        {
          supportedVersions: offeredVersions,
          actualVersion: serverSelected,
        },
      );
    }

    this.currentProtocolVersion = serverSelected;
    this.activeAdapter = effectiveAdapters?.find((a) => a.version === serverSelected);
    this.versionNegotiated = true;
    this.currentServerInfo = result.serverInfo;
    this.currentSecurity = result.security;
    if (result.protocols) {
      this.currentProtocols = structuredClone(result.protocols);
    }

    if (result.authRequired) {
      this.initialized = false;
      return result;
    }

    this.applyAuthenticatedSessionState(
      result.head,
      result.protocols,
      result.session,
      result.security,
    );

    if (this.syncTree) {
      await this.getTree({ path: "/", includeHead: true });
    }

    return result;
  }

  async authenticate(params: SessionAuthenticateParams): Promise<SessionAuthenticateResult> {
    const result = (await this.sendRequest(
      "session.authenticate",
      params,
    )) as SessionAuthenticateResult;
    const wasInitialized = this.initialized;
    this.applyAuthenticatedSessionState(
      result.head,
      undefined,
      result.session ?? this.currentSession,
      result.security,
    );
    if (!wasInitialized && this.syncTree) {
      await this.getTree({ path: "/", includeHead: true });
    }
    return result;
  }

  async resume(overrides?: Partial<SessionResumeParams>): Promise<SessionResumeResult> {
    const sessionId = overrides?.sessionId ?? this.currentSession?.sessionId;
    const resumeToken = overrides?.resumeToken ?? this.currentResumeToken;
    if (!sessionId || !resumeToken) {
      throw new AepError(
        AEP_ERROR_CODES.INVALID_PARAMS,
        "Cannot resume session without sessionId and resumeToken",
      );
    }

    const subs =
      overrides?.subscriptions ??
      [...this.subscriptions.values()].map((s) => ({
        subscriptionId: s.subscriptionId,
        lastSequence: s.lastSequence,
      }));

    const params: SessionResumeParams = {
      sessionId,
      resumeToken,
      lastControlSeq: overrides?.lastControlSeq ?? this.currentControlSeq,
      subscriptions: subs,
    };

    const result = (await this.sendRequest("session.resume", params)) as SessionResumeResult;
    this.currentResumeToken = result.resumeToken;
    this.currentControlSeq = result.currentControlSeq;
    if (result.head) {
      this.currentHead = structuredClone(result.head);
    }
    this.initialized = true;

    for (const st of result.subscriptions) {
      if (st.status === "closed") {
        const sub = this.subscriptions.get(st.subscriptionId);
        if (sub) {
          this.subscriptions.delete(st.subscriptionId);
          sub._markClosed({
            subscriptionId: st.subscriptionId,
            refId: sub.reference.refId,
            reason: "Closed during session disconnect",
          });
        }
      }
    }

    return result;
  }

  async acquireLease(params: SessionAcquireLeaseParams): Promise<SessionAcquireLeaseResult> {
    return (await this.sendRequest("session.acquireLease", params)) as SessionAcquireLeaseResult;
  }

  async releaseLease(leaseId: string): Promise<SessionReleaseLeaseResult> {
    return (await this.sendRequest("session.releaseLease", {
      leaseId,
    })) as SessionReleaseLeaseResult;
  }

  async elevate(params: SessionElevateParams): Promise<SessionElevateResult> {
    return (await this.sendRequest("session.elevate", params)) as SessionElevateResult;
  }

  async dropElevation(grantId?: string): Promise<SessionDropElevationResult> {
    return (await this.sendRequest(
      "session.dropElevation",
      grantId !== undefined ? { grantId } : {},
    )) as SessionDropElevationResult;
  }

  async resolveApproval(params: ApprovalResolveParams): Promise<ApprovalResolveResult> {
    return (await this.sendRequest("approval.resolve", params)) as ApprovalResolveResult;
  }

  async close(reason?: string): Promise<void> {
    if (this.closed) {
      return;
    }
    try {
      if (this.initialized && !this.transport.isClosed) {
        await this.sendRequest("session.close", reason ? { reason } : {});
      }
    } catch {
      // Ignore errors during graceful close
    } finally {
      this.handleTransportClosed(reason ? new Error(reason) : undefined);
      await this.transport.close(reason).catch(() => {});
    }
  }

  async getTree(params: TreeGetParams = {}, route?: RouteTarget): Promise<TreeGetResult> {
    const res = (await this.sendRequest("tree.get", params, undefined, route)) as TreeGetResult;
    if (this.syncTree && !route) {
      if (res.head) {
        this.currentHead = structuredClone(res.head);
      }
      if ((params.path ?? "/") === "/" && params.maxDepth === undefined && res.node.kind === "body") {
        this.syncedBody = res.node.children.map((c) => cloneNode(c));
      }
    }
    return res;
  }

  async queryTree(params: TreeQueryParams = {}, route?: RouteTarget): Promise<TreeQueryResult> {
    return (await this.sendRequest("tree.query", params, undefined, route)) as TreeQueryResult;
  }

  async mount(params: TreeMountParams): Promise<TreeMountResult> {
    return (await this.sendRequest("tree.mount", params)) as TreeMountResult;
  }

  async unmount(params: TreeUnmountParams): Promise<TreeUnmountResult> {
    return (await this.sendRequest("tree.unmount", params)) as TreeUnmountResult;
  }

  async listMounts(params: TreeListMountsParams = {}): Promise<TreeListMountsResult> {
    return (await this.sendRequest("tree.listMounts", params)) as TreeListMountsResult;
  }

  async listSiblings(params: TreeSiblingsParams = {}): Promise<TreeSiblingsResult> {
    return (await this.sendRequest("tree.siblings", params)) as TreeSiblingsResult;
  }

  async peerConnect(params: PeerConnectParams): Promise<PeerConnectResult> {
    return (await this.sendRequest("peer.connect", params)) as PeerConnectResult;
  }

  async getNode(
    pathOrParams: Path | NodeGetParams,
    options?: { maxDepth?: number; uid?: string; followMoves?: boolean; grantId?: string; route?: RouteTarget },
  ): Promise<NodeGetResult> {
    const params: NodeGetParams =
      typeof pathOrParams === "string"
        ? {
            path: pathOrParams,
            ...(options?.maxDepth !== undefined ? { maxDepth: options.maxDepth } : {}),
            ...(options?.uid !== undefined ? { uid: options.uid } : {}),
            ...(options?.followMoves !== undefined ? { followMoves: options.followMoves } : {}),
            ...(options?.grantId !== undefined ? { grantId: options.grantId } : {}),
          }
        : pathOrParams;
    return (await this.sendRequest("node.get", params, undefined, options?.route)) as NodeGetResult;
  }

  async loadChildren(
    pathOrParams: Path | NodeLoadChildrenParams,
    options?: {
      cursor?: string;
      limit?: number;
      uid?: string;
      followMoves?: boolean;
      grantId?: string;
    },
  ): Promise<NodeLoadChildrenResult> {
    const params: NodeLoadChildrenParams =
      typeof pathOrParams === "string"
        ? {
            path: pathOrParams,
            ...(options?.cursor !== undefined ? { cursor: options.cursor } : {}),
            ...(options?.limit !== undefined ? { limit: options.limit } : {}),
            ...(options?.uid !== undefined ? { uid: options.uid } : {}),
            ...(options?.followMoves !== undefined ? { followMoves: options.followMoves } : {}),
            ...(options?.grantId !== undefined ? { grantId: options.grantId } : {}),
          }
        : pathOrParams;

    const res = (await this.sendRequest("node.loadChildren", params)) as NodeLoadChildrenResult;

    const targetPath = res.resolvedPath ?? res.path;
    if (this.syncTree && this.syncedBody && targetPath) {
      const target = findNodeInChildren(this.syncedBody, targetPath);
      if (target && target.kind !== "channel") {
        const existing = target.children ?? [];
        for (const child of res.children) {
          const idx = existing.findIndex((c) => c.id === child.id);
          if (idx >= 0) {
            existing[idx] = cloneNode(child) as never;
          } else {
            existing.push(cloneNode(child) as never);
          }
        }
        target.children = existing as never;
        target.hasChildren = Boolean(res.hasMore);
      }
    }

    return res;
  }

  async invoke<T = unknown>(
    pathOrParams: Path | NodeInvokeParams,
    method?: string,
    params?: unknown,
    options?: {
      uid?: string;
      followMoves?: boolean;
      expectedRevision?: number;
      leaseId?: string;
      grantId?: string;
      route?: RouteTarget;
    },
  ): Promise<NodeInvokeResult<T>> {
    const reqParams: NodeInvokeParams =
      typeof pathOrParams === "string"
        ? {
            path: pathOrParams,
            method: method!,
            ...(params !== undefined ? { params } : {}),
            ...(options?.uid !== undefined ? { uid: options.uid } : {}),
            ...(options?.followMoves !== undefined ? { followMoves: options.followMoves } : {}),
            ...(options?.expectedRevision !== undefined
              ? { expectedRevision: options.expectedRevision }
              : {}),
            ...(options?.leaseId !== undefined ? { leaseId: options.leaseId } : {}),
            ...(options?.grantId !== undefined ? { grantId: options.grantId } : {}),
          }
        : pathOrParams;

    return (await this.sendRequest(
      "node.invoke",
      reqParams,
      undefined,
      options?.route,
    )) as NodeInvokeResult<T>;
  }

  async getBinary(
    refIdOrParams: string | GetBinaryParams,
    params?: GetBinaryOptions,
    options?: { grantId?: string; route?: RouteTarget },
  ): Promise<GetBinaryResult> {
    const reqParams: GetBinaryParams =
      typeof refIdOrParams === "string"
        ? {
            refId: refIdOrParams,
            ...(options?.grantId !== undefined ? { grantId: options.grantId } : {}),
            ...(params !== undefined ? { params } : {}),
          }
        : refIdOrParams;
    return (await this.sendRequest(
      "data.getBinary",
      reqParams,
      undefined,
      options?.route,
    )) as GetBinaryResult;
  }

  async putBinary(params: PutBinaryParams, route?: RouteTarget): Promise<PutBinaryResult> {
    return (await this.sendRequest("data.putBinary", params, undefined, route)) as PutBinaryResult;
  }

  async render(params: DataRenderParams): Promise<DataRenderResult> {
    return (await this.sendRequest("data.render", params)) as DataRenderResult;
  }

  async renderMinimal(
    pathOrNode: Path | AepNode,
    settings?: RenderSettings,
    options?: { universalViews?: boolean },
  ): Promise<DataRenderResult> {
    if (typeof pathOrNode === "string") {
      if (pathOrNode === "/") {
        throw new AepError(AEP_ERROR_CODES.INVALID_PATH, 'renderMinimal cannot target root "/"');
      }
      const cached = this.syncedBody ? findNodeInChildren(this.syncedBody, pathOrNode) : undefined;
      const node = cached ?? (await this.getNode(pathOrNode)).node;
      return synthesizeRenderMinimal(node, pathOrNode, settings, options);
    }
    return synthesizeRenderMinimal(pathOrNode, `/${pathOrNode.id}`, settings, options);
  }

  async hitTest(params: RenderHitTestParams): Promise<RenderHitTestResult> {
    return (await this.sendRequest("render.hitTest", params)) as RenderHitTestResult;
  }

  async openChannel(
    params: ChannelOpenParams,
    route?: RouteTarget,
  ): Promise<ClientChannelSubscription> {
    let createdSub: ClientChannelSubscription | undefined;
    await this.sendRequest(
      "channel.open",
      params,
      (rawRes) => {
        const res = rawRes as ChannelOpenResult;
        const sub = new ClientChannelSubscription(res, {
          send: (sendParams) => this.sendChannel(sendParams),
          seek: (seekParams) => this.seekChannel(seekParams),
          configure: (cfgParams) => this.configureChannel(cfgParams),
          close: (subscriptionId) => this.closeChannel(subscriptionId),
        });
        this.subscriptions.set(res.subscriptionId, sub);
        createdSub = sub;
      },
      route,
    );
    return createdSub!;
  }

  async configureChannel(params: ChannelConfigureParams): Promise<ChannelConfigureResult> {
    return (await this.sendRequest("channel.configure", params)) as ChannelConfigureResult;
  }

  async sendChannel(params: ChannelSendParams): Promise<ChannelSendResult> {
    return (await this.sendRequest("channel.send", params)) as ChannelSendResult;
  }

  async seekChannel(params: ChannelSeekParams): Promise<ChannelSeekResult> {
    return (await this.sendRequest("channel.seek", params)) as ChannelSeekResult;
  }

  async sampleChannel(params: ChannelSampleParams): Promise<ChannelSampleResult> {
    return (await this.sendRequest("channel.sample", params)) as ChannelSampleResult;
  }

  async closeChannel(subscriptionId: string): Promise<ChannelCloseResult> {
    const res = (await this.sendRequest("channel.close", {
      subscriptionId,
    })) as ChannelCloseResult;
    const sub = this.subscriptions.get(subscriptionId);
    if (sub) {
      this.subscriptions.delete(subscriptionId);
      sub._markClosed({
        subscriptionId,
        refId: sub.reference.refId,
        reason: "Closed by client",
      });
    }
    return res;
  }

  async execScript(params: ScriptExecParams): Promise<ScriptExecResult> {
    return (await this.sendRequest("script.exec", params)) as ScriptExecResult;
  }

  async execLocalScript(params: ScriptExecParams): Promise<ScriptExecResult> {
    if (!this.hasProtocol("aep-script") && this.initialized) {
      throw new AepError(AEP_ERROR_CODES.UNSUPPORTED_PROTOCOL, 'Local scripting requires "aep-script"');
    }
    return await this.scriptRuntime.exec(params, this.buildLocalScriptHostAbi(), { isClient: true });
  }

  async defineScriptMethod(params: ScriptDefineMethodParams): Promise<ScriptDefineMethodResult> {
    return (await this.sendRequest("script.defineMethod", params)) as ScriptDefineMethodResult;
  }

  async removeScriptMethod(params: ScriptRemoveMethodParams): Promise<ScriptRemoveMethodResult> {
    return (await this.sendRequest("script.removeMethod", params)) as ScriptRemoveMethodResult;
  }

  async listScriptMethods(params: ScriptListMethodsParams = {}): Promise<ScriptListMethodsResult> {
    return (await this.sendRequest("script.listMethods", params)) as ScriptListMethodsResult;
  }

  async whoami(): Promise<IdentityWhoamiResult> {
    return (await this.sendRequest("identity.whoami", {})) as IdentityWhoamiResult;
  }

  async delegateIdentity(params: IdentityDelegateParams): Promise<IdentityDelegateResult> {
    return (await this.sendRequest("identity.delegate", params)) as IdentityDelegateResult;
  }

  async revokeIdentity(params: IdentityRevokeParams): Promise<IdentityRevokeResult> {
    return (await this.sendRequest("identity.revoke", params)) as IdentityRevokeResult;
  }

  async checkAccess(params: AccessCheckParams): Promise<AccessCheckResult> {
    return (await this.sendRequest("access.check", params)) as AccessCheckResult;
  }

  async resolveAccess(params: AccessResolveParams): Promise<AccessResolveResult> {
    return (await this.sendRequest("access.resolve", params)) as AccessResolveResult;
  }

  async resolveAccessBatch(params: AccessResolveBatchParams): Promise<AccessResolveBatchResult> {
    return (await this.sendRequest("access.resolveBatch", params)) as AccessResolveBatchResult;
  }

  async getAccessPolicy(params: AccessGetPolicyParams = {}): Promise<AccessGetPolicyResult> {
    return (await this.sendRequest("access.getPolicy", params)) as AccessGetPolicyResult;
  }

  async setAccessPolicy(params: AccessSetPolicyParams): Promise<AccessSetPolicyResult> {
    return (await this.sendRequest("access.setPolicy", params)) as AccessSetPolicyResult;
  }

  async patchAccessRules(params: AccessPatchRulesParams): Promise<AccessPatchRulesResult> {
    return (await this.sendRequest("access.patchRules", params)) as AccessPatchRulesResult;
  }

  async listApprovals(params: AccessListApprovalsParams = {}): Promise<AccessListApprovalsResult> {
    return (await this.sendRequest("access.listApprovals", params)) as AccessListApprovalsResult;
  }

  private buildLocalScriptHostAbi(): ScriptHostAbi {
    return {
      get: async (path) => await this.getNode(path),
      query: async (q) => await this.queryTree(q),
      invoke: async (path, method, params) => await this.invoke(path, method, params),
      getBinary: async (refOrPath, opts) =>
        refOrPath.startsWith("/")
          ? await this.getBinary({ path: refOrPath, params: opts as GetBinaryOptions })
          : await this.getBinary(refOrPath, opts as GetBinaryOptions),
      putBinary: async (path, bytes, opts) =>
        await this.putBinary({
          path,
          data: bytes,
          mediaType: typeof opts?.["mediaType"] === "string" ? opts["mediaType"] : "application/octet-stream",
          overwrite: opts?.["overwrite"] as boolean | undefined,
        }),
      render: async (path, settings) => await this.render({ path, settings }),
      channelOpen: async (path) => await this.openChannel({ path }),
      channelSample: async (path, offset, unit) =>
        await this.sampleChannel({ path, offset, unit: unit as ChannelSampleParams["unit"] }),
      channelSend: async (subscriptionId, payload) => {
        if (payload instanceof Uint8Array) {
          return await this.sendChannel({ subscriptionId, data: payload });
        }
        return await this.sendChannel({
          subscriptionId,
          event: payload as unknown as NonNullable<ChannelSendParams["event"]>,
        });
      },
    };
  }

  onHeadUpdated(handler: (event: HeadUpdatedParams) => void): () => void {
    this.headUpdatedHandlers.add(handler);
    return () => {
      this.headUpdatedHandlers.delete(handler);
    };
  }

  onNodeAdded(handler: (event: NodeAddedParams) => void): () => void {
    this.nodeAddedHandlers.add(handler);
    return () => {
      this.nodeAddedHandlers.delete(handler);
    };
  }

  onNodeUpdated(handler: (event: NodeUpdatedParams) => void): () => void {
    this.nodeUpdatedHandlers.add(handler);
    return () => {
      this.nodeUpdatedHandlers.delete(handler);
    };
  }

  onNodeMoved(handler: (event: NodeMovedParams) => void): () => void {
    this.nodeMovedHandlers.add(handler);
    return () => {
      this.nodeMovedHandlers.delete(handler);
    };
  }

  onNodeRemoved(handler: (event: NodeRemovedParams) => void): () => void {
    this.nodeRemovedHandlers.add(handler);
    return () => {
      this.nodeRemovedHandlers.delete(handler);
    };
  }

  onNodeEvent(handler: (event: NodeEventParams) => void): () => void {
    this.nodeEventHandlers.add(handler);
    return () => {
      this.nodeEventHandlers.delete(handler);
    };
  }

  onAuthExpiring(handler: (event: SessionAuthExpiringParams) => void): () => void {
    this.authExpiringHandlers.add(handler);
    return () => {
      this.authExpiringHandlers.delete(handler);
    };
  }

  onElevationUpdated(handler: (event: SessionElevationUpdatedParams) => void): () => void {
    this.elevationUpdatedHandlers.add(handler);
    return () => {
      this.elevationUpdatedHandlers.delete(handler);
    };
  }

  onLeaseUpdated(handler: (event: SessionLeaseUpdatedParams) => void): () => void {
    this.leaseUpdatedHandlers.add(handler);
    return () => {
      this.leaseUpdatedHandlers.delete(handler);
    };
  }

  onMountAttached(handler: (event: MountAttachedParams) => void): () => void {
    this.mountAttachedHandlers.add(handler);
    return () => {
      this.mountAttachedHandlers.delete(handler);
    };
  }

  onMountDetached(handler: (event: MountDetachedParams) => void): () => void {
    this.mountDetachedHandlers.add(handler);
    return () => {
      this.mountDetachedHandlers.delete(handler);
    };
  }

  onMountStatusChanged(handler: (event: MountStatusChangedParams) => void): () => void {
    this.mountStatusChangedHandlers.add(handler);
    return () => {
      this.mountStatusChangedHandlers.delete(handler);
    };
  }

  onApprovalRequest(handler: (event: ApprovalRequestParams) => void): () => void {
    this.approvalRequestHandlers.add(handler);
    return () => {
      this.approvalRequestHandlers.delete(handler);
    };
  }

  onIdentityRevoked(handler: (event: IdentityRevokedParams) => void): () => void {
    this.identityRevokedHandlers.add(handler);
    return () => {
      this.identityRevokedHandlers.delete(handler);
    };
  }

  onAccessInvalidated(handler: (event: AccessInvalidatedParams) => void): () => void {
    this.accessInvalidatedHandlers.add(handler);
    return () => {
      this.accessInvalidatedHandlers.delete(handler);
    };
  }

  onChannelChunk(handler: (event: ChannelChunkParams) => void): () => void {
    this.channelChunkHandlers.add(handler);
    return () => {
      this.channelChunkHandlers.delete(handler);
    };
  }

  onChannelClosed(handler: (event: ChannelClosedParams) => void): () => void {
    this.channelClosedHandlers.add(handler);
    return () => {
      this.channelClosedHandlers.delete(handler);
    };
  }

  onNotification(handler: (envelope: NotificationEnvelope) => void): () => void {
    this.notificationHandlers.add(handler);
    return () => {
      this.notificationHandlers.delete(handler);
    };
  }

  onClose(handler: (error?: Error) => void): () => void {
    this.closeHandlers.add(handler);
    return () => {
      this.closeHandlers.delete(handler);
    };
  }

  onError(handler: (error: Error) => void): () => void {
    this.errorHandlers.add(handler);
    return () => {
      this.errorHandlers.delete(handler);
    };
  }

  private async sendRequest(
    method: string,
    params?: unknown,
    onResult?: (result: unknown) => void,
    route?: RouteTarget,
  ): Promise<unknown> {
    if (this.isClosed) {
      throw new AepError(AEP_ERROR_CODES.MOUNT_UNAVAILABLE, "Client transport is closed");
    }

    const id = `req-${this.nextRequestSeq++}`;
    let envelope: ControlEnvelope = {
      protocolVersion: this.currentProtocolVersion,
      kind: "request",
      id,
      method,
      ...(params !== undefined ? { params } : {}),
      ...(route !== undefined ? { route } : {}),
    };
    if (this.activeAdapter?.encodeEnvelope && method !== "session.initialize") {
      envelope = this.activeAdapter.encodeEnvelope(envelope);
    }

    return await new Promise<unknown>((resolve, reject) => {
      const timer =
        this.requestTimeoutMs > 0
          ? setTimeout(() => {
              this.pendingRequests.delete(id);
              reject(
                new AepError(
                  AEP_ERROR_CODES.MOUNT_TIMEOUT,
                  `Request "${method}" (${id}) timed out after ${this.requestTimeoutMs}ms`,
                ),
              );
            }, this.requestTimeoutMs)
          : undefined;

      this.pendingRequests.set(id, { resolve, reject, onResult, timer });

      void this.transport.send(envelope).catch((err) => {
        const pending = this.pendingRequests.get(id);
        if (pending) {
          this.pendingRequests.delete(id);
          if (pending.timer) {
            clearTimeout(pending.timer);
          }
          pending.reject(AepError.from(err, AEP_ERROR_CODES.MOUNT_UNAVAILABLE));
        }
      });
    });
  }

  private handleEnvelope(envelope: ControlEnvelope): void {
    if (this.versionNegotiated && envelope.protocolVersion !== this.currentProtocolVersion) {
      const mismatchErr = new AepError(
        AEP_ERROR_CODES.UNSUPPORTED_VERSION,
        `Inbound envelope protocolVersion "${envelope.protocolVersion}" does not match session protocolVersion "${this.currentProtocolVersion}"`,
        {
          expectedVersion: this.currentProtocolVersion,
          actualVersion: envelope.protocolVersion,
          supportedVersions: [...this.configuredSupportedVersions],
        },
      );
      if (envelope.kind === "response") {
        const pending = this.pendingRequests.get(envelope.id);
        if (pending) {
          this.pendingRequests.delete(envelope.id);
          if (pending.timer) {
            clearTimeout(pending.timer);
          }
          pending.reject(mismatchErr);
        }
      } else {
        for (const handler of this.errorHandlers) {
          handler(mismatchErr);
        }
      }
      return;
    }

    const decoded =
      this.versionNegotiated && this.activeAdapter?.decodeEnvelope
        ? this.activeAdapter.decodeEnvelope(envelope)
        : envelope;

    if (decoded.kind === "response") {
      const pending = this.pendingRequests.get(decoded.id);
      if (!pending) {
        return;
      }
      this.pendingRequests.delete(decoded.id);
      if (pending.timer) {
        clearTimeout(pending.timer);
      }
      if (decoded.ok) {
        try {
          pending.onResult?.(decoded.result);
        } catch (err) {
          pending.reject(err);
          return;
        }
        pending.resolve(decoded.result);
      } else {
        pending.reject(AepError.from(decoded.error));
      }
      return;
    }

    if (decoded.kind === "request") {
      void this.handleInboundRequest(decoded);
      return;
    }

    if (decoded.kind === "notification") {
      this.handleNotification(decoded);
    }
  }

  private async handleInboundRequest(req: RequestEnvelope): Promise<void> {
    const sendResponse = async (ok: boolean, payload: unknown): Promise<void> => {
      if (this.transport.isClosed) {
        return;
      }
      const env: ControlEnvelope = ok
        ? {
            protocolVersion: this.currentProtocolVersion,
            kind: "response",
            id: req.id,
            ok: true,
            result: payload,
          }
        : {
            protocolVersion: this.currentProtocolVersion,
            kind: "response",
            id: req.id,
            ok: false,
            error: AepError.from(payload, AEP_ERROR_CODES.INTERNAL_ERROR).toJSON(),
          };
      const out = this.activeAdapter?.encodeEnvelope ? this.activeAdapter.encodeEnvelope(env) : env;
      await this.transport.send(out).catch(() => {});
    };

    try {
      if (req.method === "approval.request") {
        const params = req.params as ApprovalRequestParams;
        for (const h of this.approvalRequestHandlers) {
          h(params);
        }
        if (this.options.onApprovalRequest) {
          const decision = await this.options.onApprovalRequest(params);
          await sendResponse(true, {
            approvalId: params.approvalId,
            decision: decision.decision,
            ...(decision.comment !== undefined ? { comment: decision.comment } : {}),
            ...(decision.receipt !== undefined ? { receipt: decision.receipt } : {}),
          });
        } else {
          await sendResponse(true, { accepted: true, approvalId: params.approvalId });
        }
        return;
      }

      if (req.method === "script.exec") {
        const res = await this.scriptRuntime.exec(
          req.params as ScriptExecParams,
          this.buildLocalScriptHostAbi(),
          { isClient: true },
        );
        await sendResponse(true, res);
        return;
      }

      if (!this.options.downstreamExport?.enabled || !this.exportTreeStore || !this.exportDataPlane) {
        throw new AepError(
          AEP_ERROR_CODES.DOWNSTREAM_EXPORT_DISABLED,
          "Downstream exports are disabled on this client",
        );
      }

      const exportSessionCtx: ServerSessionContext = {
        sessionId: this.currentSession?.sessionId ?? "downstream-export",
        role: "controller",
        protocols: this.currentProtocols,
        capabilities: this.currentCapabilities ?? buildCapabilities("aep-full"),
        priorNodes: [],
      };

      const p = (req.params ?? {}) as Record<string, unknown>;
      switch (req.method) {
        case "tree.get": {
          const path = (p["path"] as Path | undefined) ?? "/";
          const includeHead = (p["includeHead"] as boolean | undefined) ?? true;
          const node = this.exportTreeStore.getTree(path, p["maxDepth"] as number | undefined);
          await sendResponse(true, {
            ...(includeHead ? { head: this.exportTreeStore.getHead() } : {}),
            node,
          });
          return;
        }
        case "tree.query": {
          const q = p as unknown as TreeQueryParams;
          const rootPath = q.rootPath ?? "/";
          const target = this.exportTreeStore.getTree(rootPath);
          const matches = querySubtree(target, rootPath, q, this.currentProtocols);
          await sendResponse(true, paginateMatches(matches, q.cursor, q.limit));
          return;
        }
        case "node.get": {
          const path = p["path"] as Path;
          const node = this.exportTreeStore.getNode(path, p["maxDepth"] as number | undefined);
          await sendResponse(true, { path, resolvedPath: path, node });
          return;
        }
        case "node.invoke": {
          const path = p["path"] as Path;
          const method = p["method"] as string;
          const node = this.exportTreeStore.getNode(path);
          const handler = this.options.downstreamExport.onInvoke;
          if (!handler) {
            throw new AepError(
              AEP_ERROR_CODES.METHOD_NOT_FOUND,
              `No downstream export invoke handler for "${method}" on "${path}"`,
            );
          }
          const result = await handler(path, method, p["params"]);
          await sendResponse(true, {
            path,
            resolvedPath: path,
            method,
            ...(node.revision !== undefined ? { revision: node.revision } : {}),
            result,
          });
          return;
        }
        case "data.getBinary": {
          const res = await this.exportDataPlane.getBinary(
            p as unknown as GetBinaryParams,
            exportSessionCtx,
          );
          await sendResponse(true, res);
          return;
        }
        case "data.putBinary": {
          const res = await this.exportDataPlane.putBinary(
            p as unknown as PutBinaryParams,
            exportSessionCtx,
          );
          await sendResponse(true, res);
          return;
        }
        case "channel.open": {
          const res = await this.exportDataPlane.openChannel(
            p as unknown as ChannelOpenParams,
            exportSessionCtx,
            async (method, payload) => {
              if (!this.transport.isClosed) {
                const notif: NotificationEnvelope = {
                  protocolVersion: this.currentProtocolVersion,
                  kind: "notification",
                  method,
                  params: payload,
                };
                await this.transport.send(
                  this.activeAdapter?.encodeEnvelope ? this.activeAdapter.encodeEnvelope(notif) : notif,
                );
              }
            },
          );
          await sendResponse(true, res);
          await this.exportDataPlane.activateSubscription(res.subscriptionId);
          return;
        }
        case "channel.send": {
          const res = await this.exportDataPlane.sendChannel(
            p as unknown as ChannelSendParams,
            exportSessionCtx,
          );
          await sendResponse(true, res);
          return;
        }
        case "channel.close": {
          const res = await this.exportDataPlane.closeChannel(
            p["subscriptionId"] as string,
            exportSessionCtx.sessionId,
          );
          await sendResponse(true, res);
          return;
        }
        default:
          throw new AepError(
            AEP_ERROR_CODES.METHOD_NOT_FOUND,
            `Unsupported downstream export method "${req.method}"`,
          );
      }
    } catch (err) {
      await sendResponse(false, err);
    }
  }

  private handleNotification(envelope: NotificationEnvelope): void {
    if (typeof envelope.seq === "number" && envelope.seq > this.currentControlSeq) {
      this.currentControlSeq = envelope.seq;
    }
    for (const handler of this.notificationHandlers) {
      handler(envelope);
    }

    switch (envelope.method) {
      case "head.updated": {
        const params = envelope.params as HeadUpdatedParams;
        this.currentHead = structuredClone(params.head);
        for (const handler of this.headUpdatedHandlers) {
          handler(params);
        }
        break;
      }
      case "node.added": {
        const params = envelope.params as NodeAddedParams;
        this.applyNodeAdded(params);
        for (const handler of this.nodeAddedHandlers) {
          handler(params);
        }
        break;
      }
      case "node.updated": {
        const params = envelope.params as NodeUpdatedParams;
        this.applyNodeUpdated(params);
        for (const handler of this.nodeUpdatedHandlers) {
          handler(params);
        }
        break;
      }
      case "node.moved": {
        const params = envelope.params as NodeMovedParams;
        this.applyNodeMoved(params);
        for (const handler of this.nodeMovedHandlers) {
          handler(params);
        }
        break;
      }
      case "node.removed": {
        const params = envelope.params as NodeRemovedParams;
        this.applyNodeRemoved(params);
        for (const handler of this.nodeRemovedHandlers) {
          handler(params);
        }
        break;
      }
      case "node.event": {
        const params = envelope.params as NodeEventParams;
        for (const handler of this.nodeEventHandlers) {
          handler(params);
        }
        break;
      }
      case "session.authExpiring": {
        const params = envelope.params as SessionAuthExpiringParams;
        for (const handler of this.authExpiringHandlers) {
          handler(params);
        }
        break;
      }
      case "session.elevationUpdated": {
        const params = envelope.params as SessionElevationUpdatedParams;
        for (const handler of this.elevationUpdatedHandlers) {
          handler(params);
        }
        break;
      }
      case "session.leaseUpdated": {
        const params = envelope.params as SessionLeaseUpdatedParams;
        for (const handler of this.leaseUpdatedHandlers) {
          handler(params);
        }
        break;
      }
      case "mount.attached": {
        const params = envelope.params as MountAttachedParams;
        for (const handler of this.mountAttachedHandlers) {
          handler(params);
        }
        break;
      }
      case "mount.detached": {
        const params = envelope.params as MountDetachedParams;
        for (const handler of this.mountDetachedHandlers) {
          handler(params);
        }
        break;
      }
      case "mount.statusChanged": {
        const params = envelope.params as MountStatusChangedParams;
        for (const handler of this.mountStatusChangedHandlers) {
          handler(params);
        }
        break;
      }
      case "approval.request": {
        const params = envelope.params as ApprovalRequestParams;
        for (const handler of this.approvalRequestHandlers) {
          handler(params);
        }
        break;
      }
      case "identity.revoked": {
        const params = envelope.params as IdentityRevokedParams;
        for (const handler of this.identityRevokedHandlers) {
          handler(params);
        }
        break;
      }
      case "access.invalidated": {
        const params = envelope.params as AccessInvalidatedParams;
        for (const handler of this.accessInvalidatedHandlers) {
          handler(params);
        }
        break;
      }
      case "channel.chunk": {
        const params = envelope.params as ChannelChunkParams;
        const sub = this.subscriptions.get(params.subscriptionId);
        if (sub) {
          sub._pushChunk(params);
        }
        for (const handler of this.channelChunkHandlers) {
          handler(params);
        }
        break;
      }
      case "channel.closed": {
        const params = envelope.params as ChannelClosedParams;
        const sub = this.subscriptions.get(params.subscriptionId);
        if (sub) {
          this.subscriptions.delete(params.subscriptionId);
          sub._markClosed(params);
        }
        for (const handler of this.channelClosedHandlers) {
          handler(params);
        }
        break;
      }
      default:
        break;
    }
  }

  private applyNodeAdded(params: NodeAddedParams): void {
    if (!this.syncTree || !this.syncedBody) {
      return;
    }
    const cloned = cloneNode(params.node);
    if (params.parentPath === "/") {
      const idx = params.index ?? this.syncedBody.length;
      this.syncedBody.splice(idx, 0, cloned as BodyChild);
      return;
    }
    const parent = findNodeInChildren(this.syncedBody, params.parentPath);
    if (!parent || parent.kind === "channel") {
      return;
    }
    if (!parent.children) {
      parent.children = [];
    }
    const idx = params.index ?? parent.children.length;
    (parent.children as AepNode[]).splice(idx, 0, cloned);
  }

  private applyNodeUpdated(params: NodeUpdatedParams): void {
    if (!this.syncTree || !this.syncedBody || params.path === "/") {
      return;
    }
    try {
      const { parentPath, id } = splitParentPath(params.path);
      const cloned = cloneNode(params.node);
      if (parentPath === "/") {
        const idx = this.syncedBody.findIndex((c) => c.id === id);
        if (idx >= 0) {
          this.syncedBody[idx] = cloned as BodyChild;
        }
        return;
      }
      const parent = findNodeInChildren(this.syncedBody, parentPath);
      if (!parent || parent.kind === "channel" || !parent.children) {
        return;
      }
      const idx = parent.children.findIndex((c) => c.id === id);
      if (idx >= 0) {
        (parent.children as AepNode[])[idx] = cloned;
      }
    } catch {
      // Ignore invalid paths on sync mirror
    }
  }

  private applyNodeMoved(params: NodeMovedParams): void {
    if (!this.syncTree || !this.syncedBody || params.fromPath === "/" || params.toPath === "/") {
      return;
    }
    try {
      const existing = findNodeInChildren(this.syncedBody, params.fromPath);
      this.applyNodeRemoved({ path: params.fromPath });
      const { parentPath, id } = splitParentPath(params.toPath);
      const nodeToInsert = params.node
        ? cloneNode(params.node)
        : existing
          ? cloneNode(existing)
          : undefined;
      if (nodeToInsert) {
        nodeToInsert.id = id;
        this.applyNodeAdded({
          parentPath,
          node: nodeToInsert,
          ...(params.index !== undefined ? { index: params.index } : {}),
        });
      }
    } catch {
      // Ignore invalid paths on sync mirror
    }
  }

  private applyNodeRemoved(params: NodeRemovedParams): void {
    if (!this.syncTree || !this.syncedBody || params.path === "/") {
      return;
    }
    try {
      const { parentPath, id } = splitParentPath(params.path);
      if (parentPath === "/") {
        const idx = this.syncedBody.findIndex((c) => c.id === id);
        if (idx >= 0) {
          this.syncedBody.splice(idx, 1);
        }
        return;
      }
      const parent = findNodeInChildren(this.syncedBody, parentPath);
      if (!parent || parent.kind === "channel" || !parent.children) {
        return;
      }
      const idx = parent.children.findIndex((c) => c.id === id);
      if (idx >= 0) {
        parent.children.splice(idx, 1);
      }
    } catch {
      // Ignore invalid paths on sync mirror
    }
  }

  private handleTransportClosed(error?: Error): void {
    if (this.closed) {
      return;
    }
    this.closed = true;

    for (const unsub of this.unsubscribers) {
      unsub();
    }
    this.unsubscribers.length = 0;

    for (const [id, pending] of this.pendingRequests.entries()) {
      this.pendingRequests.delete(id);
      if (pending.timer) {
        clearTimeout(pending.timer);
      }
      pending.reject(
        new AepError(
          AEP_ERROR_CODES.MOUNT_UNAVAILABLE,
          error ? `Transport closed: ${error.message}` : "Transport closed",
        ),
      );
    }

    const keepForResume =
      this.initialized &&
      this.currentCapabilities?.resumption?.enabled === true &&
      typeof this.currentResumeToken === "string" &&
      Boolean(error === undefined || !error.message.includes("Closed by"));

    if (!keepForResume) {
      for (const [subId, sub] of this.subscriptions.entries()) {
        this.subscriptions.delete(subId);
        sub._markClosed({
          subscriptionId: subId,
          refId: sub.reference.refId,
          reason: error?.message ?? "Transport closed",
        });
      }
    }

    for (const handler of this.closeHandlers) {
      handler(error);
    }
  }
}
