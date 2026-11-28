import { randomUUID } from "node:crypto";
import type { AepClient } from "../client/client.js";
import type { ClientChannelSubscription } from "../client/subscription.js";
import { AEP_ERROR_CODES, AepError } from "../core/errors.js";
import {
  isPathWithin,
  isValidPath,
  matchesTypePattern,
  parsePath,
  rebasePath,
  splitParentPath,
} from "../core/path.js";
import {
  parseUpstreamRefId,
  rewriteNodeForUpstream,
  rewriteValueRefsForUpstream,
  toUpstreamRefId,
} from "../core/rewriting.js";
import { cloneNode, paginateMatches, querySubtree } from "../core/tree-utils.js";
import {
  HEAD_KEYS,
  META_KEYS,
  type AepNode,
  type AepValue,
  type BodyRoot,
  type CapabilitiesObject,
  type ChannelCloseResult,
  type ChannelConfigureParams,
  type ChannelConfigureResult,
  type ChannelNode,
  type ChannelOpenParams,
  type ChannelOpenResult,
  type ChannelSampleParams,
  type ChannelSampleResult,
  type ChannelSeekParams,
  type ChannelSeekResult,
  type ChannelSendParams,
  type ChannelSendResult,
  type DataRenderParams,
  type DataRenderResult,
  type EventDecl,
  type GetBinaryParams,
  type GetBinaryResult,
  type MetaMap,
  type MethodDecl,
  type MountSummary,
  type NodeInvokeResult,
  type NodeKind,
  type NodeLoadChildrenParams,
  type NodeLoadChildrenResult,
  type NodeOrBodyRoot,
  type NodeState,
  type Path,
  type PriorNode,
  type PropertyMap,
  type ProtocolMap,
  type PutBinaryParams,
  type PutBinaryResult,
  type SiblingDescriptor,
  type TreeListMountsParams,
  type TreeListMountsResult,
  type TreeQueryMatch,
  type TreeQueryParams,
  type TreeQueryResult,
  type TreeSiblingsParams,
  type TreeSiblingsResult,
  type TreeType,
  type TreeUnmountParams,
  type TreeUnmountResult,
} from "../core/types.js";
import {
  validateMountContainment,
  validateNodeCapabilities,
} from "../core/validation.js";
import type { ServerSessionContext } from "./data-plane.js";
import type { TreeStore } from "./tree-store.js";

export interface ServerMountOptions {
  mountId?: string;
  mode?: "pull" | "push";
  anchorPath: Path;
  client: AepClient;
  sourcePath?: Path;
  treeType?: TreeType;
  protocols?: ProtocolMap;
  replace?: boolean;
  anchorNode?: {
    kind: Exclude<NodeKind, "channel">;
    type?: string;
    properties?: PropertyMap;
    state?: NodeState;
    meta?: MetaMap;
    methods?: MethodDecl[];
    events?: EventDecl[];
  };
  lazy?: boolean;
  timeoutMs?: number;
  mountKey?: string;
  hopOrigins?: string[];
  priorNodes?: PriorNode[];
  allowElevation?: boolean;
  isolateUids?: boolean;
  stripMetaPrefixes?: string[];
  authPropagation?: {
    strategy: "none" | "static" | "token-exchange" | "passthrough";
    audience?: string;
    scopes?: string[];
    tokenEndpoint?: string;
  };
}

export interface ServerMountHostCallbacks {
  getCapabilities(): CapabilitiesObject;
  getProtocols(): ProtocolMap;
  getOriginId(): string;
  broadcastNotification(method: string, params: unknown): Promise<void>;
  onMountHeadsChanged(): Promise<void>;
}

interface MountedProviderEntry {
  mountId: string;
  mountKey: string;
  mode: "pull" | "push";
  status: "healthy" | "degraded" | "unavailable";
  anchorPath: Path;
  sourcePath: Path;
  client: AepClient;
  createdAnchor: boolean;
  lazy: boolean;
  hydrated: boolean;
  timeoutMs: number;
  allowElevation: boolean;
  isolateUids: boolean;
  stripMetaPrefixes?: string[];
  treeType?: TreeType;
  protocols: ProtocolMap;
  downstreamOrigins: string[];
  vocabularies: string[];
  unsubscribers: Array<() => void>;
}

interface ProxySubscription {
  proxySubscriptionId: string;
  mount: MountedProviderEntry;
  downstreamSub: ClientChannelSubscription;
  upstreamSessionId: string;
  upstreamPath?: Path;
  emit: (method: string, params: unknown) => Promise<void>;
  sequence: number;
  ready: boolean;
  pendingNotifications: Array<{ method: string; payload: unknown }>;
  unsubscribers: Array<() => void>;
  closed: boolean;
}

const DEFAULT_MOUNT_TIMEOUT_MS = 10_000;

function isDisconnectError(err: unknown): boolean {
  if (err instanceof AepError) {
    return (
      err.code === AEP_ERROR_CODES.MOUNT_UNAVAILABLE ||
      err.code === AEP_ERROR_CODES.MOUNT_TIMEOUT
    );
  }
  if (err instanceof Error) {
    const msg = err.message.toLowerCase();
    return (
      msg.includes("closed") ||
      msg.includes("not connected") ||
      msg.includes("not initialized") ||
      msg.includes("destroyed") ||
      msg.includes("disconnected")
    );
  }
  return false;
}

async function withMountTimeout<T>(
  mount: MountedProviderEntry | { timeoutMs: number; anchorPath: Path },
  fn: () => Promise<T>,
): Promise<T> {
  const timeoutMs = mount.timeoutMs;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      fn(),
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => {
          reject(
            new AepError(
              AEP_ERROR_CODES.MOUNT_TIMEOUT,
              `Mounted provider at "${mount.anchorPath}" timed out after ${timeoutMs}ms`,
            ),
          );
        }, timeoutMs);
      }),
    ]);
  } catch (err) {
    if (err instanceof AepError) {
      throw err;
    }
    if (isDisconnectError(err)) {
      throw new AepError(
        AEP_ERROR_CODES.MOUNT_UNAVAILABLE,
        `Mounted provider at "${mount.anchorPath}" is unavailable: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    throw AepError.from(err, AEP_ERROR_CODES.MOUNT_UNAVAILABLE);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

export class ServerMountManager {
  private readonly treeStore: TreeStore;
  private readonly host: ServerMountHostCallbacks;
  private readonly mountsByAnchor = new Map<Path, MountedProviderEntry>();
  private readonly mountsByKey = new Map<string, MountedProviderEntry>();
  private readonly mountsById = new Map<string, MountedProviderEntry>();
  private readonly proxySubscriptions = new Map<string, ProxySubscription>();

  constructor(treeStore: TreeStore, host: ServerMountHostCallbacks) {
    this.treeStore = treeStore;
    this.host = host;
  }

  hasMounts(): boolean {
    return this.mountsByAnchor.size > 0;
  }

  getMountCount(): number {
    return this.mountsByAnchor.size;
  }

  getMountedOriginIds(): string[] {
    const set = new Set<string>();
    for (const mount of this.mountsByAnchor.values()) {
      for (const origin of mount.downstreamOrigins) {
        set.add(origin);
      }
    }
    return [...set];
  }

  getMountedVocabularies(): string[] {
    const set = new Set<string>();
    for (const mount of this.mountsByAnchor.values()) {
      for (const vocab of mount.vocabularies) {
        set.add(vocab);
      }
    }
    return [...set];
  }

  findMountForPath(path: Path): MountedProviderEntry | undefined {
    for (const mount of this.mountsByAnchor.values()) {
      if (isPathWithin(path, mount.anchorPath)) {
        return mount;
      }
    }
    return undefined;
  }

  findMountByIdOrSibling(idOrKey: string): MountedProviderEntry | undefined {
    return (
      this.mountsById.get(idOrKey) ??
      this.mountsByKey.get(idOrKey) ??
      [...this.mountsByAnchor.values()].find((m) => splitParentPath(m.anchorPath).id === idOrKey)
    );
  }

  isMountedRoot(path: Path): boolean {
    return this.mountsByAnchor.has(path);
  }

  getClientForMount(mount: MountedProviderEntry): AepClient {
    return mount.client;
  }

  async mount(
    options: ServerMountOptions,
  ): Promise<{ mountId: string; anchorPath: Path; mountKey: string; protocols: ProtocolMap }> {
    const capabilities = this.host.getCapabilities();
    const hostProtocols = this.host.getProtocols();
    if (!hostProtocols["aep-mesh"]) {
      throw new AepError(
        AEP_ERROR_CODES.UNSUPPORTED_PROTOCOL,
        'Mounting requires "aep-mesh" sub-protocol',
      );
    }
    if (!isValidPath(options.anchorPath) || options.anchorPath === "/") {
      throw new AepError(
        AEP_ERROR_CODES.INVALID_PATH,
        `Mount anchorPath must be a valid non-root path: "${options.anchorPath}"`,
      );
    }

    const sourcePath: Path = options.sourcePath ?? "/";
    if (!isValidPath(sourcePath)) {
      throw new AepError(
        AEP_ERROR_CODES.INVALID_PATH,
        `Mount sourcePath is invalid: "${sourcePath}"`,
      );
    }

    if (this.mountsByAnchor.has(options.anchorPath)) {
      if (!options.replace) {
        throw new AepError(
          AEP_ERROR_CODES.MOUNT_ALREADY_EXISTS,
          `Mount already exists at "${options.anchorPath}"`,
        );
      }
      await this.unmount({ anchorPath: options.anchorPath });
    }

    for (const existingAnchor of this.mountsByAnchor.keys()) {
      if (
        isPathWithin(options.anchorPath, existingAnchor) ||
        isPathWithin(existingAnchor, options.anchorPath)
      ) {
        throw new AepError(
          AEP_ERROR_CODES.MOUNT_ALREADY_EXISTS,
          `Mount anchor "${options.anchorPath}" conflicts with existing mount "${existingAnchor}"`,
        );
      }
    }

    const timeoutMs = options.timeoutMs ?? DEFAULT_MOUNT_TIMEOUT_MS;
    const mountId =
      options.mountId ??
      options.mountKey ??
      `mnt-${this.mountsByKey.size + 1}-${randomUUID().slice(0, 6)}`;
    const mountKey = options.mountKey ?? mountId;
    if (this.mountsByKey.has(mountKey)) {
      throw new AepError(AEP_ERROR_CODES.INVALID_PARAMS, `Duplicate mountKey "${mountKey}"`);
    }

    const hostOriginId = this.host.getOriginId();
    if (options.priorNodes?.some((h) => h.hopId === hostOriginId || h.providerId === hostOriginId)) {
      throw new AepError(
        AEP_ERROR_CODES.MOUNT_CYCLE,
        `Cyclic passthrough mount detected for origin "${hostOriginId}" in priorNodes`,
      );
    }

    const client = options.client;
    if (!client.isInitialized) {
      const forwardedPriorNodes: PriorNode[] = [
        ...(options.priorNodes ?? []),
        {
          hopId: hostOriginId,
          providerId: hostOriginId,
          anchorPath: options.anchorPath,
        },
      ];
      await withMountTimeout({ timeoutMs, anchorPath: options.anchorPath }, () =>
        client.initialize({ priorNodes: forwardedPriorNodes }),
      );
    }

    const downstreamHead = client.head;
    const rawOriginId = downstreamHead[HEAD_KEYS.ORIGIN_ID];
    const downstreamOrigin = typeof rawOriginId === "string" ? rawOriginId : undefined;
    const downstreamMountOriginsRaw = downstreamHead[HEAD_KEYS.MOUNT_ORIGINS];
    const downstreamMountOrigins: string[] = Array.isArray(downstreamMountOriginsRaw)
      ? downstreamMountOriginsRaw.filter((v): v is string => typeof v === "string")
      : [];

    const combinedOrigins = new Set<string>(options.hopOrigins ?? []);
    for (const origin of downstreamMountOrigins) {
      combinedOrigins.add(origin);
    }
    if (downstreamOrigin) {
      combinedOrigins.add(downstreamOrigin);
    }

    if (combinedOrigins.has(hostOriginId)) {
      throw new AepError(
        AEP_ERROR_CODES.MOUNT_CYCLE,
        `Cyclic passthrough mount detected for origin "${hostOriginId}" at "${options.anchorPath}"`,
      );
    }

    // Diamond DAG detection: if same downstream origin already mounted elsewhere, isolate UIDs
    const alreadyMountedOrigin =
      downstreamOrigin !== undefined &&
      [...this.mountsByAnchor.values()].some((m) => m.downstreamOrigins.includes(downstreamOrigin));
    const isolateUids = options.isolateUids ?? alreadyMountedOrigin;

    const existingAnchor = this.treeStore.findNodeInternal(options.anchorPath);
    let anchorKind: NodeKind;
    let anchorType: string | undefined;
    let anchorParentKind: NodeKind | "body";
    let anchorParentType: string | undefined;
    const { parentPath, id: anchorId } = splitParentPath(options.anchorPath);

    if (parentPath === "/") {
      anchorParentKind = "body";
    } else {
      const parentNode = this.treeStore.findNodeInternal(parentPath);
      if (!parentNode) {
        throw new AepError(
          AEP_ERROR_CODES.NODE_NOT_FOUND,
          `Mount parent path "${parentPath}" not found`,
        );
      }
      anchorParentKind = parentNode.kind;
      anchorParentType = parentNode.type;
    }

    if (existingAnchor) {
      anchorKind = existingAnchor.kind;
      anchorType = existingAnchor.type;
    } else {
      anchorKind = options.anchorNode?.kind ?? "ou";
      anchorType = options.anchorNode?.type;
    }

    if (
      options.lazy &&
      (anchorKind === "channel" || (options.anchorNode?.kind as string | undefined) === "channel")
    ) {
      throw new AepError(
        AEP_ERROR_CODES.INVALID_MESSAGE,
        `Channel mount anchor "${options.anchorPath}" cannot be lazy`,
      );
    }

    let initialSubtree: NodeOrBodyRoot | undefined;
    if (!options.lazy) {
      const treeRes = await withMountTimeout({ timeoutMs, anchorPath: options.anchorPath }, () =>
        client.getTree({ path: sourcePath, includeHead: false }),
      );
      initialSubtree = treeRes.node;

      if (sourcePath === "/") {
        validateMountContainment(anchorKind, initialSubtree, anchorType);
        if (initialSubtree.kind === "body") {
          for (const child of initialSubtree.children) {
            validateNodeCapabilities(child, capabilities, `${options.anchorPath}/${child.id}`);
          }
        }
      } else {
        validateMountContainment(anchorParentKind, initialSubtree, anchorParentType);
        if (initialSubtree.kind !== "body") {
          validateNodeCapabilities(initialSubtree, capabilities, options.anchorPath);
        }
      }
    }

    const vocabRaw = downstreamHead[HEAD_KEYS.VOCABULARIES];
    const vocabularies: string[] = Array.isArray(vocabRaw)
      ? vocabRaw.filter((v): v is string => typeof v === "string")
      : [];

    const mountedProtocols: ProtocolMap =
      options.protocols ??
      (client.protocols && Object.keys(client.protocols).length > 0
        ? structuredClone(client.protocols)
        : (downstreamHead[HEAD_KEYS.PROTOCOLS] as ProtocolMap | undefined) ?? {
            "aep-core": { version: client.protocolVersion, features: [] },
          });

    const treeType: TreeType | undefined =
      options.treeType ??
      (typeof downstreamHead[HEAD_KEYS.TREE_TYPE] === "string"
        ? (downstreamHead[HEAD_KEYS.TREE_TYPE] as string)
        : undefined);

    const mountMetaValue: AepValue = {
      mountId,
      providerId: mountKey,
      mode: options.mode ?? "pull",
      status: "healthy",
      protocols: mountedProtocols as unknown as AepValue,
      ...(treeType !== undefined ? { treeType } : {}),
      ...(client.serverInfo ? { serverInfo: client.serverInfo as unknown as AepValue } : {}),
    };

    let createdAnchor = false;
    if (!existingAnchor) {
      if (sourcePath === "/") {
        const baseKind = options.anchorNode?.kind ?? "ou";
        const newAnchor = {
          id: anchorId,
          kind: baseKind,
          ...(options.anchorNode?.type !== undefined ? { type: options.anchorNode.type } : {}),
          ...(options.anchorNode?.properties !== undefined
            ? { properties: structuredClone(options.anchorNode.properties) }
            : {}),
          ...(options.anchorNode?.state !== undefined
            ? { state: structuredClone(options.anchorNode.state) }
            : {}),
          meta: {
            ...(options.anchorNode?.meta ?? {}),
            [META_KEYS.MOUNT]: mountMetaValue,
          },
          ...(options.anchorNode?.methods !== undefined
            ? { methods: structuredClone(options.anchorNode.methods) }
            : {}),
          ...(options.anchorNode?.events !== undefined
            ? { events: structuredClone(options.anchorNode.events) }
            : {}),
          ...(options.lazy ? { hasChildren: true } : {}),
        } as AepNode;
        this.treeStore.addNode(parentPath, newAnchor, undefined, capabilities);
        createdAnchor = true;
      } else if (!options.lazy && initialSubtree && initialSubtree.kind !== "body") {
        const mergedType = options.anchorNode?.type ?? initialSubtree.type;
        const mergedProperties =
          initialSubtree.properties || options.anchorNode?.properties
            ? {
                ...(initialSubtree.properties ? structuredClone(initialSubtree.properties) : {}),
                ...(options.anchorNode?.properties
                  ? structuredClone(options.anchorNode.properties)
                  : {}),
              }
            : undefined;
        const mergedState =
          initialSubtree.state || options.anchorNode?.state
            ? {
                ...(initialSubtree.state ? structuredClone(initialSubtree.state) : {}),
                ...(options.anchorNode?.state ? structuredClone(options.anchorNode.state) : {}),
              }
            : undefined;
        const mergedMethods = options.anchorNode?.methods ?? initialSubtree.methods;
        const mergedEvents = options.anchorNode?.events ?? initialSubtree.events;
        const mergedMeta: MetaMap = {
          ...(initialSubtree.meta ? structuredClone(initialSubtree.meta) : {}),
          ...(options.anchorNode?.meta ? structuredClone(options.anchorNode.meta) : {}),
          [META_KEYS.MOUNT]: mountMetaValue,
        };

        const newAnchor: AepNode =
          initialSubtree.kind === "channel"
            ? {
                id: anchorId,
                kind: "channel",
                ...(mergedType !== undefined ? { type: mergedType } : {}),
                ...(initialSubtree.locality !== undefined ? { locality: initialSubtree.locality } : {}),
                ...(mergedProperties !== undefined ? { properties: mergedProperties } : {}),
                ...(mergedState !== undefined ? { state: mergedState } : {}),
                ...(mergedMethods !== undefined ? { methods: structuredClone(mergedMethods) } : {}),
                ...(mergedEvents !== undefined ? { events: structuredClone(mergedEvents) } : {}),
                meta: mergedMeta,
                mediaType: initialSubtree.mediaType,
                direction: initialSubtree.direction,
                deliveryMode: initialSubtree.deliveryMode,
                ...(initialSubtree.payloadMode !== undefined
                  ? { payloadMode: initialSubtree.payloadMode }
                  : {}),
                ...(initialSubtree.streamRef !== undefined
                  ? { streamRef: structuredClone(initialSubtree.streamRef) }
                  : {}),
              }
            : ({
                id: anchorId,
                kind: initialSubtree.kind,
                ...(mergedType !== undefined ? { type: mergedType } : {}),
                ...(initialSubtree.locality !== undefined ? { locality: initialSubtree.locality } : {}),
                ...(mergedProperties !== undefined ? { properties: mergedProperties } : {}),
                ...(mergedState !== undefined ? { state: mergedState } : {}),
                ...(mergedMethods !== undefined ? { methods: structuredClone(mergedMethods) } : {}),
                ...(mergedEvents !== undefined ? { events: structuredClone(mergedEvents) } : {}),
                meta: mergedMeta,
              } as AepNode);
        this.treeStore.addNode(parentPath, newAnchor, undefined, capabilities);
        createdAnchor = true;
      } else {
        const baseKind = options.anchorNode?.kind ?? "ou";
        if ((baseKind as string) === "channel") {
          throw new AepError(
            AEP_ERROR_CODES.INVALID_MESSAGE,
            `Channel anchor "${options.anchorPath}" cannot be mounted lazily`,
          );
        }
        const newAnchor = {
          id: anchorId,
          kind: baseKind,
          ...(options.anchorNode?.type !== undefined ? { type: options.anchorNode.type } : {}),
          ...(options.anchorNode?.properties !== undefined
            ? { properties: structuredClone(options.anchorNode.properties) }
            : {}),
          ...(options.anchorNode?.state !== undefined
            ? { state: structuredClone(options.anchorNode.state) }
            : {}),
          meta: {
            ...(options.anchorNode?.meta ?? {}),
            [META_KEYS.MOUNT]: mountMetaValue,
          },
          ...(options.anchorNode?.methods !== undefined
            ? { methods: structuredClone(options.anchorNode.methods) }
            : {}),
          ...(options.anchorNode?.events !== undefined
            ? { events: structuredClone(options.anchorNode.events) }
            : {}),
          ...(options.lazy ? { hasChildren: true } : {}),
        } as AepNode;
        this.treeStore.addNode(parentPath, newAnchor, undefined, capabilities);
        createdAnchor = true;
      }
    } else {
      this.treeStore.updateNode(
        options.anchorPath,
        (prev) => ({
          ...prev,
          meta: {
            ...(prev.meta ?? {}),
            [META_KEYS.MOUNT]: mountMetaValue,
          },
          ...(options.lazy && prev.kind !== "channel" ? { hasChildren: true } : {}),
        }),
        capabilities,
      );
    }

    const entry: MountedProviderEntry = {
      mountId,
      mountKey,
      mode: options.mode ?? "pull",
      status: "healthy",
      anchorPath: options.anchorPath,
      sourcePath,
      client,
      createdAnchor,
      lazy: Boolean(options.lazy),
      hydrated: !options.lazy,
      timeoutMs,
      allowElevation: Boolean(options.allowElevation),
      isolateUids,
      ...(options.stripMetaPrefixes ? { stripMetaPrefixes: [...options.stripMetaPrefixes] } : {}),
      ...(treeType !== undefined ? { treeType } : {}),
      protocols: mountedProtocols,
      downstreamOrigins: [...combinedOrigins],
      vocabularies,
      unsubscribers: [],
    };

    this.attachDownstreamListeners(entry);
    this.mountsByAnchor.set(options.anchorPath, entry);
    this.mountsByKey.set(mountKey, entry);
    this.mountsById.set(mountId, entry);

    await this.host.onMountHeadsChanged();

    await this.host.broadcastNotification("mount.attached", {
      mountId,
      anchorPath: options.anchorPath,
      mode: entry.mode,
      ...(treeType !== undefined ? { treeType } : {}),
      protocols: mountedProtocols,
    });

    if (createdAnchor) {
      const hydratedAnchor = await this.getNodeOrTreeFromMount(entry, options.anchorPath);
      await this.host.broadcastNotification("node.added", {
        parentPath,
        node: hydratedAnchor,
      });
    } else if (initialSubtree && initialSubtree.kind === "body") {
      for (const child of initialSubtree.children) {
        const rewritten = rewriteNodeForUpstream(child, "/", options.anchorPath, entry.mountKey, {
          stripMetaPrefixes: entry.stripMetaPrefixes,
          isolateUid: entry.isolateUids,
          originPath: `/${child.id}`,
        });
        await this.host.broadcastNotification("node.added", {
          parentPath: options.anchorPath,
          node: rewritten,
        });
      }
    }

    return {
      mountId,
      anchorPath: options.anchorPath,
      mountKey,
      protocols: mountedProtocols,
    };
  }

  async unmount(
    anchorPathOrParams: Path | TreeUnmountParams,
    reason?: string,
  ): Promise<TreeUnmountResult> {
    const params: TreeUnmountParams =
      typeof anchorPathOrParams === "string"
        ? { anchorPath: anchorPathOrParams }
        : anchorPathOrParams;

    let entry: MountedProviderEntry | undefined;
    if (params.anchorPath) {
      entry = this.mountsByAnchor.get(params.anchorPath);
    } else if (params.mountId) {
      entry = this.mountsById.get(params.mountId) ?? this.mountsByKey.get(params.mountId);
    }
    if (!entry) {
      throw new AepError(
        AEP_ERROR_CODES.MOUNT_NOT_FOUND,
        `No mount found for "${params.mountId ?? params.anchorPath}"`,
      );
    }

    this.mountsByAnchor.delete(entry.anchorPath);
    this.mountsByKey.delete(entry.mountKey);
    this.mountsById.delete(entry.mountId);

    for (const unsub of entry.unsubscribers) {
      unsub();
    }
    entry.unsubscribers.length = 0;

    for (const sub of [...this.proxySubscriptions.values()]) {
      if (sub.mount === entry) {
        await this.closeProxySubscription(sub, "Mount unmounted", true);
      }
    }

    if (entry.createdAnchor) {
      if (this.treeStore.findNodeInternal(entry.anchorPath)) {
        this.treeStore.removeNode(entry.anchorPath);
        await this.host.broadcastNotification("node.removed", { path: entry.anchorPath });
      }
    } else if (this.treeStore.findNodeInternal(entry.anchorPath)) {
      const updated = this.treeStore.updateNode(entry.anchorPath, (prev) => {
        const nextMeta = prev.meta ? { ...prev.meta } : undefined;
        if (nextMeta) {
          delete nextMeta[META_KEYS.MOUNT];
        }
        return {
          ...prev,
          ...(nextMeta && Object.keys(nextMeta).length > 0 ? { meta: nextMeta } : { meta: undefined }),
        };
      });
      await this.host.broadcastNotification("node.updated", { path: entry.anchorPath, node: updated });
    }

    await this.host.broadcastNotification("mount.detached", {
      mountId: entry.mountId,
      anchorPath: entry.anchorPath,
      ...(reason !== undefined ? { reason } : {}),
    });

    await this.host.onMountHeadsChanged();
    return {
      unmounted: true,
      mountId: entry.mountId,
      anchorPath: entry.anchorPath,
    };
  }

  listMounts(params?: TreeListMountsParams): TreeListMountsResult {
    const rootPath = params?.rootPath ?? "/";
    parsePath(rootPath);
    const mounts: MountSummary[] = [];
    for (const entry of this.mountsByAnchor.values()) {
      if (!isPathWithin(entry.anchorPath, rootPath)) {
        continue;
      }
      mounts.push({
        mountId: entry.mountId,
        anchorPath: entry.anchorPath,
        remotePath: entry.sourcePath,
        mode: entry.mode,
        status: entry.status,
        ...(entry.treeType !== undefined ? { treeType: entry.treeType } : {}),
        protocols: structuredClone(entry.protocols),
      });
    }
    return { mounts };
  }

  getSiblings(params?: TreeSiblingsParams): TreeSiblingsResult {
    const excludeAnchor = params?.path;
    const siblings: SiblingDescriptor[] = [];
    for (const entry of this.mountsByAnchor.values()) {
      if (excludeAnchor && isPathWithin(excludeAnchor, entry.anchorPath)) {
        continue;
      }
      if (params?.hasProtocol && !entry.protocols[params.hasProtocol]) {
        continue;
      }
      if (params?.types && params.types.length > 0) {
        const anchorNode = this.treeStore.findNodeInternal(entry.anchorPath);
        const typeCandidate = anchorNode?.type ?? entry.treeType;
        if (!params.types.some((pat) => matchesTypePattern(typeCandidate, pat))) {
          continue;
        }
      }
      const anchorSeg = splitParentPath(entry.anchorPath).id;
      siblings.push({
        siblingId: anchorSeg,
        anchorPath: entry.anchorPath,
        ...(entry.treeType !== undefined ? { treeType: entry.treeType } : {}),
        protocols: structuredClone(entry.protocols),
        peerConnectSupported: Boolean(this.host.getProtocols()["aep-mesh"]?.features.includes("brokeredPeer")),
      });
    }
    return { siblings };
  }

  async closeAll(): Promise<void> {
    for (const entry of this.mountsByAnchor.values()) {
      for (const unsub of entry.unsubscribers) {
        unsub();
      }
      entry.unsubscribers.length = 0;
    }
    this.mountsByAnchor.clear();
    this.mountsByKey.clear();
    this.mountsById.clear();
    for (const sub of [...this.proxySubscriptions.values()]) {
      await this.closeProxySubscription(sub, "Server closing", false);
    }
  }

  async closeSessionSubscriptions(sessionId: string): Promise<void> {
    for (const sub of [...this.proxySubscriptions.values()]) {
      if (sub.upstreamSessionId === sessionId) {
        await this.closeProxySubscription(sub, "Session closed", false);
      }
    }
  }

  private attachDownstreamListeners(entry: MountedProviderEntry): void {
    entry.unsubscribers.push(
      entry.client.onNodeAdded((ev) => {
        if (!isPathWithin(ev.parentPath, entry.sourcePath)) {
          return;
        }
        const parentPath = rebasePath(ev.parentPath, entry.sourcePath, entry.anchorPath);
        if (!parentPath) {
          return;
        }
        const node = rewriteNodeForUpstream(ev.node, entry.sourcePath, entry.anchorPath, entry.mountKey, {
          stripMetaPrefixes: entry.stripMetaPrefixes,
          isolateUid: entry.isolateUids,
          originPath: ev.parentPath === "/" ? `/${ev.node.id}` : `${ev.parentPath}/${ev.node.id}`,
        });
        void this.host.broadcastNotification("node.added", {
          parentPath,
          node,
          ...(ev.index !== undefined ? { index: ev.index } : {}),
        });
      }),
    );

    entry.unsubscribers.push(
      entry.client.onNodeUpdated((ev) => {
        if (!isPathWithin(ev.path, entry.sourcePath)) {
          return;
        }
        const path = rebasePath(ev.path, entry.sourcePath, entry.anchorPath);
        if (!path) {
          return;
        }
        const node = rewriteNodeForUpstream(ev.node, entry.sourcePath, entry.anchorPath, entry.mountKey, {
          stripMetaPrefixes: entry.stripMetaPrefixes,
          isolateUid: entry.isolateUids,
          originPath: ev.path,
        });
        if (ev.path === entry.sourcePath && entry.sourcePath !== "/") {
          node.id = splitParentPath(entry.anchorPath).id;
        }
        void this.host.broadcastNotification("node.updated", { path, node });
      }),
    );

    entry.unsubscribers.push(
      entry.client.onNodeMoved((ev) => {
        if (!isPathWithin(ev.fromPath, entry.sourcePath) || !isPathWithin(ev.toPath, entry.sourcePath)) {
          return;
        }
        const fromPath = rebasePath(ev.fromPath, entry.sourcePath, entry.anchorPath);
        const toPath = rebasePath(ev.toPath, entry.sourcePath, entry.anchorPath);
        if (!fromPath || !toPath) {
          return;
        }
        for (const proxy of this.proxySubscriptions.values()) {
          if (proxy.mount === entry && proxy.upstreamPath && isPathWithin(proxy.upstreamPath, fromPath)) {
            const relocated = rebasePath(proxy.upstreamPath, fromPath, toPath);
            if (relocated) {
              proxy.upstreamPath = relocated;
            }
          }
        }
        const rewrittenNode = ev.node
          ? rewriteNodeForUpstream(ev.node, entry.sourcePath, entry.anchorPath, entry.mountKey, {
              stripMetaPrefixes: entry.stripMetaPrefixes,
              isolateUid: entry.isolateUids,
              originPath: ev.toPath,
            })
          : undefined;
        void this.host.broadcastNotification("node.moved", {
          fromPath,
          toPath,
          ...(ev.uid !== undefined ? { uid: entry.isolateUids ? toUpstreamRefId(entry.mountKey, ev.uid) : ev.uid } : {}),
          ...(rewrittenNode !== undefined ? { node: rewrittenNode } : {}),
          ...(ev.index !== undefined ? { index: ev.index } : {}),
        });
      }),
    );

    entry.unsubscribers.push(
      entry.client.onNodeRemoved((ev) => {
        if (!isPathWithin(ev.path, entry.sourcePath)) {
          return;
        }
        const path = rebasePath(ev.path, entry.sourcePath, entry.anchorPath);
        if (!path) {
          return;
        }
        void this.host.broadcastNotification("node.removed", { path });
      }),
    );

    entry.unsubscribers.push(
      entry.client.onNodeEvent((ev) => {
        if (!isPathWithin(ev.path, entry.sourcePath)) {
          return;
        }
        const path = rebasePath(ev.path, entry.sourcePath, entry.anchorPath);
        if (!path) {
          return;
        }
        void this.host.broadcastNotification("node.event", {
          ...ev,
          path,
          ...(ev.data !== undefined
            ? { data: rewriteValueRefsForUpstream(ev.data, entry.mountKey) }
            : {}),
        });
      }),
    );

    entry.unsubscribers.push(
      entry.client.onClose(() => {
        entry.status = "unavailable";
        if (this.treeStore.findNodeInternal(entry.anchorPath)) {
          try {
            this.treeStore.updateNode(entry.anchorPath, (prev) => ({
              ...prev,
              meta: {
                ...(prev.meta ?? {}),
                [META_KEYS.MOUNT]: {
                  mountId: entry.mountId,
                  providerId: entry.mountKey,
                  mode: entry.mode,
                  status: "unavailable",
                },
              },
            }));
          } catch {
            // Ignore metadata update errors on teardown
          }
        }
        void this.host.broadcastNotification("mount.statusChanged", {
          mountId: entry.mountId,
          anchorPath: entry.anchorPath,
          status: "unavailable",
        });
        for (const sub of [...this.proxySubscriptions.values()]) {
          if (sub.mount === entry) {
            void this.closeProxySubscription(sub, "Mounted provider disconnected", true);
          }
        }
      }),
    );
  }

  private async getNodeOrTreeFromMount(
    mount: MountedProviderEntry,
    upstreamPath: Path,
    maxDepth?: number,
  ): Promise<AepNode> {
    const downstreamPath = rebasePath(upstreamPath, mount.anchorPath, mount.sourcePath);
    if (!downstreamPath) {
      throw new AepError(AEP_ERROR_CODES.INVALID_PATH, `Path "${upstreamPath}" outside mount`);
    }

    if (upstreamPath === mount.anchorPath && mount.sourcePath === "/") {
      const localAnchor = this.treeStore.getNode(mount.anchorPath, 0);
      if (maxDepth !== undefined && maxDepth <= 0) {
        return localAnchor.kind === "channel" ? localAnchor : { ...localAnchor, hasChildren: true };
      }
      const childDepth = maxDepth !== undefined ? maxDepth - 1 : undefined;
      const res = await withMountTimeout(mount, () =>
        mount.client.getTree({
          path: "/",
          ...(childDepth !== undefined ? { maxDepth: childDepth + 1 } : {}),
          includeHead: false,
        }),
      );
      mount.hydrated = true;
      if (res.node.kind !== "body") {
        throw new AepError(
          AEP_ERROR_CODES.INVALID_MESSAGE,
          "Expected BodyRoot when mounting downstream root '/'",
        );
      }
      const rewrittenChildren = res.node.children.map((child) =>
        rewriteNodeForUpstream(child, "/", mount.anchorPath, mount.mountKey, {
          stripMetaPrefixes: mount.stripMetaPrefixes,
          isolateUid: mount.isolateUids,
          originPath: `/${child.id}`,
        }),
      );
      return {
        ...(localAnchor as Exclude<AepNode, ChannelNode>),
        children: rewrittenChildren as never,
      };
    }

    const res = await withMountTimeout(mount, () =>
      mount.client.getTree({
        path: downstreamPath,
        ...(maxDepth !== undefined ? { maxDepth } : {}),
        includeHead: false,
      }),
    );
    mount.hydrated = true;
    if (res.node.kind === "body") {
      throw new AepError(
        AEP_ERROR_CODES.INVALID_MESSAGE,
        `Expected node at "${downstreamPath}" but received BodyRoot`,
      );
    }
    const rewritten = rewriteNodeForUpstream(
      res.node,
      mount.sourcePath,
      mount.anchorPath,
      mount.mountKey,
      {
        stripMetaPrefixes: mount.stripMetaPrefixes,
        isolateUid: mount.isolateUids,
        originPath: downstreamPath,
      },
    );
    if (upstreamPath === mount.anchorPath && mount.sourcePath !== "/") {
      rewritten.id = splitParentPath(mount.anchorPath).id;
    }
    return rewritten;
  }

  async getTree(path: Path = "/", maxDepth?: number): Promise<NodeOrBodyRoot> {
    const directMount = this.findMountForPath(path);
    if (directMount) {
      return await this.getNodeOrTreeFromMount(directMount, path, maxDepth);
    }

    const localTree = this.treeStore.getTree(path, maxDepth);
    if (!this.hasMounts()) {
      return localTree;
    }

    const hydrateNode = async (
      node: AepNode,
      nodePath: Path,
      remainingDepth: number | undefined,
    ): Promise<AepNode> => {
      const mount = this.mountsByAnchor.get(nodePath);
      if (mount) {
        if (remainingDepth !== undefined && remainingDepth <= 0) {
          return node.kind === "channel" ? node : { ...node, hasChildren: true };
        }
        if (mount.lazy && !mount.hydrated) {
          return node.kind === "channel" ? node : { ...node, hasChildren: true };
        }
        try {
          return await this.getNodeOrTreeFromMount(mount, nodePath, remainingDepth);
        } catch {
          mount.status = "unavailable";
          return {
            ...node,
            meta: {
              ...(node.meta ?? {}),
              [META_KEYS.MOUNT]: {
                mountId: mount.mountId,
                providerId: mount.mountKey,
                mode: mount.mode,
                status: "unavailable",
              },
            },
          };
        }
      }
      if (node.kind === "channel" || !node.children) {
        return node;
      }
      if (remainingDepth !== undefined && remainingDepth <= 0) {
        return node;
      }
      const nextDepth = remainingDepth !== undefined ? remainingDepth - 1 : undefined;
      const nextChildren = await Promise.all(
        node.children.map((child) =>
          hydrateNode(child, `${nodePath}/${child.id}`, nextDepth),
        ),
      );
      return {
        ...node,
        children: nextChildren as never,
      };
    };

    if (localTree.kind === "body") {
      if (maxDepth !== undefined && maxDepth <= 0) {
        return localTree;
      }
      const childDepth = maxDepth !== undefined ? maxDepth - 1 : undefined;
      const hydratedChildren = await Promise.all(
        localTree.children.map((child) => hydrateNode(child, `/${child.id}`, childDepth)),
      );
      return {
        ...localTree,
        children: hydratedChildren as BodyRoot["children"],
      };
    }

    return await hydrateNode(localTree, path, maxDepth);
  }

  async getNode(path: Path, maxDepth?: number): Promise<AepNode> {
    if (path === "/") {
      throw new AepError(AEP_ERROR_CODES.INVALID_PATH, 'node.get cannot target root "/"');
    }
    const directMount = this.findMountForPath(path);
    if (directMount) {
      return await this.getNodeOrTreeFromMount(directMount, path, maxDepth);
    }
    const result = await this.getTree(path, maxDepth);
    if (result.kind === "body") {
      throw new AepError(AEP_ERROR_CODES.INVALID_PATH, 'node.get cannot target root "/"');
    }
    return result;
  }

  async queryTree(params: TreeQueryParams): Promise<TreeQueryResult> {
    const rootPath = params.rootPath ?? "/";
    parsePath(rootPath);

    const directMount = this.findMountForPath(rootPath);
    if (directMount) {
      const downstreamRoot = rebasePath(rootPath, directMount.anchorPath, directMount.sourcePath)!;
      const res = await withMountTimeout(directMount, () =>
        directMount.client.queryTree({
          ...params,
          rootPath: downstreamRoot,
        }),
      );
      const rewrittenMatches: TreeQueryMatch[] = res.matches.map((m) => ({
        path: rebasePath(m.path, directMount.sourcePath, directMount.anchorPath)!,
        node: rewriteNodeForUpstream(
          m.node,
          directMount.sourcePath,
          directMount.anchorPath,
          directMount.mountKey,
          {
            stripMetaPrefixes: directMount.stripMetaPrefixes,
            isolateUid: directMount.isolateUids,
            originPath: m.path,
          },
        ),
        depth: m.depth,
      }));
      return {
        matches: rewrittenMatches,
        totalCount: res.totalCount,
        ...(res.nextCursor !== undefined ? { nextCursor: res.nextCursor } : {}),
      };
    }

    const localTarget = this.treeStore.getTree(rootPath);
    let localMatches = querySubtree(localTarget, rootPath, params, this.host.getProtocols());

    const nonRootMountsWithSourceNode = new Set<Path>();
    for (const mount of this.mountsByAnchor.values()) {
      if (mount.sourcePath !== "/") {
        nonRootMountsWithSourceNode.add(mount.anchorPath);
      }
    }
    if (nonRootMountsWithSourceNode.size > 0) {
      localMatches = localMatches.filter((m) => !nonRootMountsWithSourceNode.has(m.path));
    }

    const rootSegLen = parsePath(rootPath).length;
    const mountedMatches: TreeQueryMatch[] = [];

    for (const mount of this.mountsByAnchor.values()) {
      if (!isPathWithin(mount.anchorPath, rootPath)) {
        continue;
      }
      const anchorDepth = parsePath(mount.anchorPath).length - rootSegLen;
      if (params.maxDepth !== undefined && anchorDepth > params.maxDepth) {
        continue;
      }
      const remainingDepth =
        params.maxDepth !== undefined ? params.maxDepth - anchorDepth : undefined;
      if (mount.sourcePath === "/" && remainingDepth === 0) {
        continue;
      }
      try {
        const res = await withMountTimeout(mount, () =>
          mount.client.queryTree({
            ...params,
            rootPath: mount.sourcePath,
            ...(remainingDepth !== undefined ? { maxDepth: remainingDepth } : {}),
            cursor: undefined,
            limit: undefined,
          }),
        );
        for (const m of res.matches) {
          const upstreamPath = rebasePath(m.path, mount.sourcePath, mount.anchorPath);
          if (!upstreamPath) {
            continue;
          }
          const rewritten = rewriteNodeForUpstream(
            m.node,
            mount.sourcePath,
            mount.anchorPath,
            mount.mountKey,
            {
              stripMetaPrefixes: mount.stripMetaPrefixes,
              isolateUid: mount.isolateUids,
              originPath: m.path,
            },
          );
          if (m.path === mount.sourcePath && mount.sourcePath !== "/") {
            rewritten.id = splitParentPath(mount.anchorPath).id;
          }
          mountedMatches.push({
            path: upstreamPath,
            node: rewritten,
            depth: anchorDepth + m.depth,
          });
        }
      } catch {
        // Fault isolation when spanning sibling mounts from an ancestor query
      }
    }

    const combined = [...localMatches, ...mountedMatches];
    return paginateMatches(combined, params.cursor, params.limit);
  }

  async loadChildren(
    mount: MountedProviderEntry,
    params: NodeLoadChildrenParams & { path: Path },
  ): Promise<NodeLoadChildrenResult> {
    const downstreamPath = rebasePath(params.path, mount.anchorPath, mount.sourcePath);
    if (!downstreamPath) {
      throw new AepError(AEP_ERROR_CODES.INVALID_PATH, `Path "${params.path}" outside mount`);
    }

    if (params.path === mount.anchorPath && mount.sourcePath === "/") {
      const treeRes = await withMountTimeout(mount, () =>
        mount.client.getTree({ path: "/", maxDepth: 1, includeHead: false }),
      );
      mount.hydrated = true;
      if (treeRes.node.kind !== "body") {
        throw new AepError(AEP_ERROR_CODES.INVALID_MESSAGE, "Expected BodyRoot from mounted '/'");
      }
      const rewritten = treeRes.node.children.map((child) =>
        rewriteNodeForUpstream(child, "/", mount.anchorPath, mount.mountKey, {
          stripMetaPrefixes: mount.stripMetaPrefixes,
          isolateUid: mount.isolateUids,
          originPath: `/${child.id}`,
        }),
      );
      let offset = 0;
      if (params.cursor !== undefined) {
        if (!/^\d+$/.test(params.cursor)) {
          throw new AepError(AEP_ERROR_CODES.INVALID_PARAMS, `Invalid cursor "${params.cursor}"`);
        }
        offset = Number(params.cursor);
      }
      if (params.limit !== undefined && (!Number.isInteger(params.limit) || params.limit <= 0)) {
        throw new AepError(AEP_ERROR_CODES.INVALID_PARAMS, "limit must be a positive integer");
      }
      const end = params.limit !== undefined ? offset + params.limit : undefined;
      const page = rewritten.slice(offset, end);
      const nextOffset = offset + page.length;
      const hasMore = params.limit !== undefined && nextOffset < rewritten.length;
      return {
        path: params.path,
        children: page,
        hasMore,
        ...(hasMore ? { nextCursor: String(nextOffset) } : {}),
      };
    }

    const res = await withMountTimeout(mount, () =>
      mount.client.loadChildren(downstreamPath, {
        ...(params.cursor !== undefined ? { cursor: params.cursor } : {}),
        ...(params.limit !== undefined ? { limit: params.limit } : {}),
        ...(mount.allowElevation && params.grantId !== undefined
          ? { grantId: params.grantId }
          : {}),
      }),
    );
    mount.hydrated = true;
    return {
      path: params.path!,
      children: res.children.map((child) =>
        rewriteNodeForUpstream(child, mount.sourcePath, mount.anchorPath, mount.mountKey, {
          stripMetaPrefixes: mount.stripMetaPrefixes,
          isolateUid: mount.isolateUids,
          originPath: downstreamPath === "/" ? `/${child.id}` : `${downstreamPath}/${child.id}`,
        }),
      ),
      ...(res.hasMore !== undefined ? { hasMore: res.hasMore } : {}),
      ...(res.nextCursor !== undefined ? { nextCursor: res.nextCursor } : {}),
    };
  }

  private mapMountElevationError(mount: MountedProviderEntry, err: unknown): never {
    if (err instanceof AepError && err.code === AEP_ERROR_CODES.ELEVATION_REQUIRED) {
      if (!mount.allowElevation) {
        throw new AepError(
          AEP_ERROR_CODES.ELEVATION_DENIED,
          `Elevation required by mounted provider at "${mount.anchorPath}" cannot cross mount boundary (allowElevation is false)`,
        );
      }
      if (err.data && typeof err.data === "object" && !Array.isArray(err.data)) {
        const d = { ...(err.data as Record<string, unknown>) };
        if (typeof d["targetPath"] === "string") {
          const rebased = rebasePath(d["targetPath"], mount.sourcePath, mount.anchorPath);
          if (rebased) d["targetPath"] = rebased;
        }
        if (typeof d["approvalEndpointPath"] === "string") {
          const rebased = rebasePath(d["approvalEndpointPath"], mount.sourcePath, mount.anchorPath);
          if (rebased) d["approvalEndpointPath"] = rebased;
        }
        throw new AepError(AEP_ERROR_CODES.ELEVATION_REQUIRED, err.message, d);
      }
    }
    throw err;
  }

  async invokeMounted(
    mount: MountedProviderEntry,
    path: Path,
    method: string,
    params: unknown,
    session: ServerSessionContext,
    options?: {
      expectedRevision?: number;
      leaseId?: string;
      grantId?: string;
    },
  ): Promise<NodeInvokeResult> {
    const downstreamPath = rebasePath(path, mount.anchorPath, mount.sourcePath);
    if (!downstreamPath) {
      throw new AepError(AEP_ERROR_CODES.INVALID_PATH, `Path "${path}" outside mount`);
    }

    if (session.role === "observer") {
      const nodeRes = await withMountTimeout(mount, () =>
        mount.client.getNode(downstreamPath, { maxDepth: 0 }),
      );
      const decl = nodeRes.node.methods?.find((m) => m.name === method);
      if (decl) {
        const sideEffects = decl.sideEffects ?? "write";
        if (sideEffects === "write") {
          throw new AepError(
            AEP_ERROR_CODES.READ_ONLY_SESSION,
            `Observer session cannot invoke write method "${method}" on mounted path "${path}"`,
          );
        }
      } else {
        throw new AepError(
          AEP_ERROR_CODES.READ_ONLY_SESSION,
          `Observer session cannot invoke unannotated method "${method}" on mounted path "${path}"`,
        );
      }
    }

    try {
      const res = await withMountTimeout(mount, () =>
        mount.client.invoke(downstreamPath, method, params, {
          ...(options?.expectedRevision !== undefined
            ? { expectedRevision: options.expectedRevision }
            : {}),
          ...(mount.allowElevation && options?.grantId !== undefined
            ? { grantId: options.grantId }
            : {}),
        }),
      );
      return {
        path,
        method,
        ...(res.revision !== undefined ? { revision: res.revision } : {}),
        result: rewriteValueRefsForUpstream(res.result, mount.mountKey),
      };
    } catch (err) {
      return this.mapMountElevationError(mount, err);
    }
  }

  async renderMounted(
    mount: MountedProviderEntry,
    path: Path,
    params: DataRenderParams,
  ): Promise<DataRenderResult> {
    const downstreamPath = rebasePath(path, mount.anchorPath, mount.sourcePath);
    if (!downstreamPath) {
      throw new AepError(AEP_ERROR_CODES.INVALID_PATH, `Path "${path}" outside mount`);
    }
    try {
      const res = await withMountTimeout(mount, () =>
        mount.client.render({
          path: downstreamPath,
          ...(mount.allowElevation && params.grantId !== undefined
            ? { grantId: params.grantId }
            : {}),
          ...(params.settings !== undefined ? { settings: params.settings } : {}),
        }),
      );
      let rebasedMap: Record<string, Path> | undefined;
      if (res.pathMap) {
        rebasedMap = {};
        for (const [k, v] of Object.entries(res.pathMap)) {
          rebasedMap[k] = rebasePath(v, mount.sourcePath, mount.anchorPath) ?? v;
        }
      }
      return {
        ...res,
        path,
        ...(res.resolvedPath !== undefined
          ? {
              resolvedPath:
                rebasePath(res.resolvedPath, mount.sourcePath, mount.anchorPath) ?? path,
            }
          : {}),
        ...(res.reference !== undefined
          ? {
              reference: {
                ...res.reference,
                refId: toUpstreamRefId(mount.mountKey, res.reference.refId),
              },
            }
          : {}),
        ...(rebasedMap !== undefined ? { pathMap: rebasedMap } : {}),
      };
    } catch (err) {
      return this.mapMountElevationError(mount, err);
    }
  }

  canHandleBinaryRef(refId: string): boolean {
    const parsed = parseUpstreamRefId(refId);
    return parsed !== null && this.mountsByKey.has(parsed.mountKey);
  }

  async getBinary(params: GetBinaryParams): Promise<GetBinaryResult> {
    if (params.path) {
      const mount = this.findMountForPath(params.path);
      if (mount) {
        const downstreamPath = rebasePath(params.path, mount.anchorPath, mount.sourcePath)!;
        const res = await withMountTimeout(mount, () =>
          mount.client.getBinary({
            path: downstreamPath,
            ...(params.followMoves !== undefined ? { followMoves: params.followMoves } : {}),
            ...(params.params !== undefined ? { params: params.params } : {}),
          }),
        );
        return {
          reference: {
            ...res.reference,
            refId: toUpstreamRefId(mount.mountKey, res.reference.refId),
          },
          data: res.data,
        };
      }
    }

    const parsed = params.refId ? parseUpstreamRefId(params.refId) : null;
    if (!parsed) {
      throw new AepError(AEP_ERROR_CODES.BINARY_NOT_FOUND, `BinaryRef "${params.refId}" not found`);
    }
    const mount = this.mountsByKey.get(parsed.mountKey);
    if (!mount) {
      throw new AepError(AEP_ERROR_CODES.BINARY_NOT_FOUND, `BinaryRef "${params.refId}" not found`);
    }
    const res = await withMountTimeout(mount, () =>
      mount.client.getBinary(parsed.downstreamRefId, params.params),
    );
    return {
      reference: {
        ...res.reference,
        refId: toUpstreamRefId(mount.mountKey, res.reference.refId),
      },
      data: res.data,
    };
  }

  async putBinary(mount: MountedProviderEntry, params: PutBinaryParams): Promise<PutBinaryResult> {
    const downstreamPath = rebasePath(params.path, mount.anchorPath, mount.sourcePath);
    if (!downstreamPath) {
      throw new AepError(AEP_ERROR_CODES.INVALID_PATH, `Path "${params.path}" outside mount`);
    }
    const res = await withMountTimeout(mount, () =>
      mount.client.putBinary({
        ...params,
        path: downstreamPath,
        ...(mount.allowElevation && params.grantId !== undefined
          ? { grantId: params.grantId }
          : {}),
      }),
    );
    return {
      ...res,
      path: params.path,
      reference: {
        ...res.reference,
        refId: toUpstreamRefId(mount.mountKey, res.reference.refId),
      },
    };
  }

  async configureChannel(
    mount: MountedProviderEntry,
    params: ChannelConfigureParams,
  ): Promise<ChannelConfigureResult> {
    const downstreamPath = params.path
      ? rebasePath(params.path, mount.anchorPath, mount.sourcePath) ?? undefined
      : undefined;
    return await withMountTimeout(mount, () =>
      mount.client.configureChannel({
        ...(params.subscriptionId !== undefined ? { subscriptionId: params.subscriptionId } : {}),
        ...(downstreamPath !== undefined ? { path: downstreamPath } : {}),
        ...(params.uid !== undefined ? { uid: params.uid } : {}),
        params: params.params,
      }),
    );
  }

  resolveMountedChannelTarget(
    path?: Path,
    refId?: string,
  ): { mount: MountedProviderEntry; downstreamPath?: Path; downstreamRefId?: string } | null {
    const mountByPath = path !== undefined ? this.findMountForPath(path) : undefined;
    let mountByRef: MountedProviderEntry | undefined;
    let downstreamRefId: string | undefined;

    if (refId !== undefined) {
      const parsed = parseUpstreamRefId(refId);
      if (parsed) {
        mountByRef = this.mountsByKey.get(parsed.mountKey);
        downstreamRefId = parsed.downstreamRefId;
      }
    }

    if (mountByPath && refId !== undefined && (!mountByRef || mountByPath !== mountByRef)) {
      throw new AepError(
        AEP_ERROR_CODES.INVALID_PARAMS,
        `Channel path "${path}" and refId "${refId}" do not belong to the same mounted provider`,
      );
    }
    if (!mountByPath && mountByRef && path !== undefined) {
      throw new AepError(
        AEP_ERROR_CODES.INVALID_PARAMS,
        `Channel path "${path}" and refId "${refId}" do not belong to the same mounted provider`,
      );
    }

    const mount = mountByPath ?? mountByRef;
    if (!mount) {
      return null;
    }

    const downstreamPath =
      path !== undefined ? rebasePath(path, mount.anchorPath, mount.sourcePath) ?? undefined : undefined;
    return {
      mount,
      ...(downstreamPath !== undefined ? { downstreamPath } : {}),
      ...(downstreamRefId !== undefined ? { downstreamRefId } : {}),
    };
  }

  async openChannel(
    target: { mount: MountedProviderEntry; downstreamPath?: Path; downstreamRefId?: string },
    params: ChannelOpenParams,
    session: ServerSessionContext,
    emit: (method: string, payload: unknown) => Promise<void>,
  ): Promise<ChannelOpenResult> {
    const { mount, downstreamPath, downstreamRefId } = target;

    if (session.role === "observer" && downstreamPath) {
      const nodeRes = await withMountTimeout(mount, () =>
        mount.client.getNode(downstreamPath, { maxDepth: 0 }),
      );
      if (nodeRes.node.kind === "channel") {
        if (nodeRes.node.direction === "act") {
          throw new AepError(
            AEP_ERROR_CODES.READ_ONLY_SESSION,
            `Observer session cannot open mounted "act" channel "${params.path}"`,
          );
        }
        if (
          nodeRes.node.direction === "duplex" &&
          session.capabilities.sessions?.allowObserverStreams === false
        ) {
          throw new AepError(
            AEP_ERROR_CODES.READ_ONLY_SESSION,
            `Observer session cannot subscribe to mounted "duplex" channel "${params.path}"`,
          );
        }
      }
    }

    let downstreamSub: ClientChannelSubscription;
    try {
      downstreamSub = await withMountTimeout(mount, () =>
        mount.client.openChannel({
          ...(downstreamPath !== undefined ? { path: downstreamPath } : {}),
          ...(downstreamRefId !== undefined ? { refId: downstreamRefId } : {}),
          ...(mount.allowElevation && params.grantId !== undefined
            ? { grantId: params.grantId }
            : {}),
          ...(params.params !== undefined ? { params: params.params } : {}),
        }),
      );
    } catch (err) {
      return this.mapMountElevationError(mount, err);
    }

    if (
      session.role === "observer" &&
      (downstreamSub.direction === "act" ||
        (downstreamSub.direction === "duplex" &&
          session.capabilities.sessions?.allowObserverStreams === false))
    ) {
      await downstreamSub.close().catch(() => {});
      throw new AepError(
        AEP_ERROR_CODES.READ_ONLY_SESSION,
        `Observer session cannot open mounted "${downstreamSub.direction}" channel`,
      );
    }

    const proxySubscriptionId = `sub-${randomUUID()}`;
    const upstreamPath =
      downstreamSub.path !== undefined
        ? rebasePath(downstreamSub.path, mount.sourcePath, mount.anchorPath) ?? params.path
        : params.path;

    const proxy: ProxySubscription = {
      proxySubscriptionId,
      mount,
      downstreamSub,
      upstreamSessionId: session.sessionId,
      ...(upstreamPath !== undefined ? { upstreamPath } : {}),
      emit,
      sequence: 0,
      ready: false,
      pendingNotifications: [],
      unsubscribers: [],
      closed: false,
    };

    proxy.unsubscribers.push(
      downstreamSub.onChunk((chunk) => {
        if (proxy.closed) {
          return;
        }
        proxy.sequence += 1;
        const payload = {
          subscriptionId: proxySubscriptionId,
          refId: toUpstreamRefId(mount.mountKey, chunk.refId),
          sequence: proxy.sequence,
          timestamp: chunk.timestamp,
          mediaType: chunk.mediaType,
          ...(chunk.offset !== undefined ? { offset: chunk.offset } : {}),
          ...(chunk.data !== undefined ? { data: chunk.data } : {}),
          ...(chunk.event !== undefined ? { event: chunk.event } : {}),
          ...(chunk.isFinal !== undefined ? { isFinal: chunk.isFinal } : {}),
        };
        if (!proxy.ready) {
          proxy.pendingNotifications.push({ method: "channel.chunk", payload });
          return;
        }
        void emit("channel.chunk", payload);
      }),
    );

    proxy.unsubscribers.push(
      downstreamSub.onClosed((ev) => {
        void this.closeProxySubscription(proxy, ev.reason, true);
      }),
    );

    this.proxySubscriptions.set(proxySubscriptionId, proxy);

    return {
      subscriptionId: proxySubscriptionId,
      ...(upstreamPath !== undefined ? { path: upstreamPath, resolvedPath: upstreamPath } : {}),
      reference: {
        ...downstreamSub.reference,
        refId: toUpstreamRefId(mount.mountKey, downstreamSub.reference.refId),
      },
      direction: downstreamSub.direction,
      payloadMode: downstreamSub.payloadMode,
    };
  }

  hasProxySubscription(subscriptionId: string): boolean {
    return this.proxySubscriptions.has(subscriptionId);
  }

  getProxySubscription(subscriptionId: string): { path?: Path; sessionId: string } | undefined {
    const proxy = this.proxySubscriptions.get(subscriptionId);
    if (!proxy || proxy.closed) {
      return undefined;
    }
    return { path: proxy.upstreamPath, sessionId: proxy.upstreamSessionId };
  }

  async sendChannel(
    params: ChannelSendParams,
    session: ServerSessionContext,
  ): Promise<ChannelSendResult> {
    const proxy = this.proxySubscriptions.get(params.subscriptionId);
    if (!proxy || proxy.closed || proxy.upstreamSessionId !== session.sessionId) {
      throw new AepError(
        AEP_ERROR_CODES.CHANNEL_NOT_FOUND,
        `Active subscription "${params.subscriptionId}" not found`,
      );
    }
    if (session.role === "observer") {
      throw new AepError(
        AEP_ERROR_CODES.READ_ONLY_SESSION,
        "Observer session cannot send frames on mounted channel",
      );
    }
    if (proxy.downstreamSub.direction === "sense") {
      throw new AepError(
        AEP_ERROR_CODES.DIRECTION_MISMATCH,
        "Cannot call channel.send on sense-only mounted channel",
      );
    }
    if (proxy.downstreamSub.payloadMode === "event") {
      if (!params.event || params.data !== undefined) {
        throw new AepError(
          AEP_ERROR_CODES.PAYLOAD_MODE_MISMATCH,
          "Event channel requires event and MUST NOT include data",
        );
      }
      return await withMountTimeout(proxy.mount, () =>
        proxy.downstreamSub.sendEvent(params.event!, {
          ...(params.sequence !== undefined ? { sequence: params.sequence } : {}),
          ...(params.timestamp !== undefined ? { timestamp: params.timestamp } : {}),
          ...(params.mediaType !== undefined ? { mediaType: params.mediaType } : {}),
          ...(params.isFinal !== undefined ? { isFinal: params.isFinal } : {}),
        }),
      );
    }
    if (!(params.data instanceof Uint8Array) || params.event !== undefined) {
      throw new AepError(
        AEP_ERROR_CODES.PAYLOAD_MODE_MISMATCH,
        "Binary channel requires data and MUST NOT include event",
      );
    }
    return await withMountTimeout(proxy.mount, () =>
      proxy.downstreamSub.send(params.data!, {
        ...(params.sequence !== undefined ? { sequence: params.sequence } : {}),
        ...(params.timestamp !== undefined ? { timestamp: params.timestamp } : {}),
        ...(params.mediaType !== undefined ? { mediaType: params.mediaType } : {}),
        ...(params.isFinal !== undefined ? { isFinal: params.isFinal } : {}),
      }),
    );
  }

  async seekChannel(
    params: ChannelSeekParams,
    session: ServerSessionContext,
  ): Promise<ChannelSeekResult> {
    const proxy = this.proxySubscriptions.get(params.subscriptionId);
    if (!proxy || proxy.closed || proxy.upstreamSessionId !== session.sessionId) {
      throw new AepError(
        AEP_ERROR_CODES.CHANNEL_NOT_FOUND,
        `Active subscription "${params.subscriptionId}" not found`,
      );
    }
    const res = await withMountTimeout(proxy.mount, () =>
      proxy.downstreamSub.seek(params.offset, params.unit),
    );
    return {
      ...res,
      subscriptionId: proxy.proxySubscriptionId,
    };
  }

  async sampleChannel(
    target: { mount: MountedProviderEntry; downstreamPath?: Path; downstreamRefId?: string },
    params: ChannelSampleParams,
  ): Promise<ChannelSampleResult> {
    try {
      const res = await withMountTimeout(target.mount, () =>
        target.mount.client.sampleChannel({
          ...(target.downstreamPath !== undefined ? { path: target.downstreamPath } : {}),
          ...(target.downstreamRefId !== undefined ? { refId: target.downstreamRefId } : {}),
          offset: params.offset,
          ...(params.unit !== undefined ? { unit: params.unit } : {}),
          ...(target.mount.allowElevation && params.grantId !== undefined
            ? { grantId: params.grantId }
            : {}),
          ...(params.params !== undefined ? { params: params.params } : {}),
        }),
      );
      return {
        ...res,
        ...(res.resolvedPath !== undefined
          ? {
              resolvedPath:
                rebasePath(res.resolvedPath, target.mount.sourcePath, target.mount.anchorPath) ??
                res.resolvedPath,
            }
          : {}),
        reference: {
          ...res.reference,
          refId: toUpstreamRefId(target.mount.mountKey, res.reference.refId),
        },
      };
    } catch (err) {
      return this.mapMountElevationError(target.mount, err);
    }
  }

  async closeChannel(subscriptionId: string, sessionId: string): Promise<ChannelCloseResult> {
    const proxy = this.proxySubscriptions.get(subscriptionId);
    if (!proxy || proxy.upstreamSessionId !== sessionId) {
      throw new AepError(
        AEP_ERROR_CODES.CHANNEL_NOT_FOUND,
        `Active subscription "${subscriptionId}" not found`,
      );
    }
    await this.closeProxySubscription(proxy, undefined, false);
    return { closed: true, subscriptionId };
  }

  async activateSubscription(subscriptionId: string): Promise<void> {
    const proxy = this.proxySubscriptions.get(subscriptionId);
    if (!proxy || proxy.ready) {
      return;
    }
    proxy.ready = true;
    const queued = proxy.pendingNotifications.splice(0, proxy.pendingNotifications.length);
    for (const item of queued) {
      try {
        await proxy.emit(item.method, item.payload);
      } catch {
        // Ignore upstream emit errors
      }
    }
    if (proxy.closed) {
      this.proxySubscriptions.delete(subscriptionId);
    }
  }

  private async closeProxySubscription(
    proxy: ProxySubscription,
    reason: string | undefined,
    notifyUpstream: boolean,
  ): Promise<void> {
    if (proxy.closed) {
      return;
    }
    proxy.closed = true;
    if (proxy.ready || !notifyUpstream) {
      this.proxySubscriptions.delete(proxy.proxySubscriptionId);
    }
    for (const unsub of proxy.unsubscribers) {
      unsub();
    }
    proxy.unsubscribers.length = 0;

    try {
      if (!proxy.downstreamSub.isClosed) {
        await proxy.downstreamSub.close();
      }
    } catch {
      // Ignore downstream close errors
    }

    if (notifyUpstream) {
      const payload = {
        subscriptionId: proxy.proxySubscriptionId,
        refId: toUpstreamRefId(proxy.mount.mountKey, proxy.downstreamSub.reference.refId),
        ...(reason !== undefined ? { reason } : {}),
      };
      if (!proxy.ready) {
        proxy.pendingNotifications.push({ method: "channel.closed", payload });
        return;
      }
      try {
        await proxy.emit("channel.closed", payload);
      } catch {
        // Ignore upstream emit errors
      }
    }
  }
}
