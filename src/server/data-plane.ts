import { randomUUID } from "node:crypto";
import { AEP_ERROR_CODES, AepError } from "../core/errors.js";
import {
  isPathWithin,
  isValidMimeTypeTag,
  isValidPath,
  rebasePath,
  splitParentPath,
} from "../core/path.js";
import { hasProtocol, hasProtocolFeature } from "../core/profiles.js";
import type {
  AepNode,
  AepValue,
  BinaryRef,
  BodyChild,
  CapabilitiesObject,
  ChannelChunkParams,
  ChannelConfigureParams,
  ChannelConfigureResult,
  ChannelEvent,
  ChannelNode,
  ChannelOpenOptions,
  ChannelOpenParams,
  ChannelOpenResult,
  ChannelSampleParams,
  ChannelSampleResult,
  ChannelSeekParams,
  ChannelSeekResult,
  ChannelSendParams,
  ChannelSendResult,
  GetBinaryOptions,
  GetBinaryParams,
  GetBinaryResult,
  ObjectNode,
  Path,
  PayloadMode,
  PrincipalDescriptor,
  PriorNode,
  ProtocolMap,
  PutBinaryParams,
  PutBinaryResult,
  ResumedSubscriptionStatus,
  SeekUnit,
  SessionRole,
  StreamRef,
} from "../core/types.js";
import type { TreeStore } from "./tree-store.js";

export interface ServerSessionContext {
  readonly sessionId: string;
  readonly role: SessionRole;
  readonly protocols: ProtocolMap;
  readonly capabilities: CapabilitiesObject;
  readonly priorNodes: PriorNode[];
  readonly peerIdentity?: Record<string, AepValue>;
  readonly principal?: PrincipalDescriptor;
}

export type BinaryProviderResult =
  | Uint8Array
  | {
      reference?: Partial<BinaryRef>;
      data: Uint8Array;
    };

export type BinaryProviderFn = (
  params: GetBinaryOptions | undefined,
  session: ServerSessionContext,
) => Promise<BinaryProviderResult> | BinaryProviderResult;

export type PutBinaryHandlerFn = (
  params: PutBinaryParams,
  session: ServerSessionContext,
) => Promise<PutBinaryResult> | PutBinaryResult;

export interface ChannelChunkInput {
  data?: Uint8Array;
  event?: ChannelEvent;
  mediaType?: string;
  timestamp?: string;
  offset?: number;
  isFinal?: boolean;
}

export interface ChannelSubscriptionContext {
  readonly subscriptionId: string;
  readonly path: Path;
  readonly channel: ChannelNode;
  readonly reference: StreamRef;
  readonly payloadMode: PayloadMode;
  readonly session: ServerSessionContext;
  readonly params?: ChannelOpenOptions;
  sendChunk(chunk: ChannelChunkInput): Promise<void>;
  close(reason?: string): Promise<void>;
}

export interface ServerChannelSampleOutput {
  data?: Uint8Array;
  event?: ChannelEvent;
  mediaType?: string;
  timestamp?: string;
  offset?: number;
  unit?: SeekUnit;
}

export interface ServerChannelHandler {
  onOpen?(ctx: ChannelSubscriptionContext): Promise<void> | void;
  onConfigure?(
    params: ChannelConfigureParams["params"],
    channel: ChannelNode,
    session: ServerSessionContext,
    ctx?: ChannelSubscriptionContext,
  ): Promise<Record<string, AepValue> | void> | Record<string, AepValue> | void;
  onSend?(
    params: ChannelSendParams,
    ctx: ChannelSubscriptionContext,
  ):
    | Promise<{ accepted?: boolean; sequence?: number } | void>
    | { accepted?: boolean; sequence?: number }
    | void;
  onSeek?(
    params: ChannelSeekParams,
    ctx: ChannelSubscriptionContext,
  ): Promise<{ offset?: number; unit?: SeekUnit } | void> | { offset?: number; unit?: SeekUnit } | void;
  onSample?(
    params: ChannelSampleParams,
    channel: ChannelNode,
    session: ServerSessionContext,
  ): Promise<ServerChannelSampleOutput> | ServerChannelSampleOutput;
  onClose?(ctx: ChannelSubscriptionContext): Promise<void> | void;
}

interface BinaryEntry {
  reference: BinaryRef;
  provider: BinaryProviderFn;
}

interface ActiveSubscription {
  subscriptionId: string;
  path: Path;
  channel: ChannelNode;
  reference: StreamRef;
  payloadMode: PayloadMode;
  session: ServerSessionContext;
  params?: ChannelOpenOptions;
  handler?: ServerChannelHandler;
  emit: (method: string, params: unknown) => Promise<void>;
  sequence: number;
  ready: boolean;
  detached: boolean;
  pendingNotifications: Array<{ method: string; payload: unknown }>;
  chunkHistory: ChannelChunkParams[];
  closed: boolean;
  ctx: ChannelSubscriptionContext;
}

const MAX_CHUNK_HISTORY = 1000;

function findChannelByRefId(
  children: readonly BodyChild[],
  refId: string,
): { path: Path; node: ChannelNode } | undefined {
  const walk = (
    nodes: readonly AepNode[],
    parentPath: Path,
  ): { path: Path; node: ChannelNode } | undefined => {
    for (const node of nodes) {
      const nodePath = parentPath === "/" ? `/${node.id}` : `${parentPath}/${node.id}`;
      if (node.kind === "channel") {
        if (node.streamRef?.refId === refId) {
          return { path: nodePath, node };
        }
      } else if (node.children) {
        const found = walk(node.children, nodePath);
        if (found) {
          return found;
        }
      }
    }
    return undefined;
  };
  return walk(children, "/");
}

function isValidChannelEvent(value: unknown): value is ChannelEvent {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const record = value as Record<string, unknown>;
  if (!Object.prototype.hasOwnProperty.call(record, "payload")) {
    return false;
  }
  if (record["name"] !== undefined && typeof record["name"] !== "string") {
    return false;
  }
  if (record["id"] !== undefined && typeof record["id"] !== "string") {
    return false;
  }
  return true;
}

function inferObjectType(mediaType: string): string {
  if (mediaType.startsWith("image/")) return "object/image";
  if (mediaType.startsWith("video/")) return "object/video";
  if (mediaType.startsWith("audio/")) return "object/audio";
  if (mediaType.startsWith("text/") || mediaType === "application/pdf") return "object/document";
  return "object/file";
}

function sliceBytes(data: Uint8Array, opts?: GetBinaryOptions): Uint8Array {
  if (!opts || (opts.offset === undefined && opts.length === undefined)) {
    return data;
  }
  const start = opts.offset ?? 0;
  if (!Number.isInteger(start) || start < 0) {
    throw new AepError(AEP_ERROR_CODES.INVALID_PARAMS, "getBinary offset must be a non-negative integer");
  }
  if (opts.length !== undefined && (!Number.isInteger(opts.length) || opts.length <= 0)) {
    throw new AepError(AEP_ERROR_CODES.INVALID_PARAMS, "getBinary length must be a positive integer");
  }
  const end = opts.length !== undefined ? start + opts.length : undefined;
  return data.subarray(start, end);
}

export class DataPlaneManager {
  private readonly treeStore: TreeStore;
  private readonly binaries = new Map<string, BinaryEntry>();
  private readonly channelHandlers = new Map<string, ServerChannelHandler>();
  private readonly subscriptions = new Map<string, ActiveSubscription>();
  private putBinaryHandler?: PutBinaryHandlerFn;

  constructor(treeStore: TreeStore) {
    this.treeStore = treeStore;
  }

  registerBinary(
    reference: BinaryRef,
    provider: Uint8Array | BinaryProviderFn,
  ): void {
    if (!reference.refId || !reference.mediaType) {
      throw new AepError(
        AEP_ERROR_CODES.INVALID_REFERENCE,
        "BinaryRef requires non-empty refId and mediaType",
      );
    }
    const fn: BinaryProviderFn =
      provider instanceof Uint8Array
        ? () => new Uint8Array(provider)
        : provider;
    this.binaries.set(reference.refId, {
      reference: structuredClone(reference),
      provider: fn,
    });
  }

  unregisterBinary(refId: string): boolean {
    return this.binaries.delete(refId);
  }

  onPutBinary(handler: PutBinaryHandlerFn): void {
    this.putBinaryHandler = handler;
  }

  registerChannel(pathOrRefId: string, handler: ServerChannelHandler): void {
    this.channelHandlers.set(pathOrRefId, handler);
  }

  unregisterChannel(pathOrRefId: string): boolean {
    return this.channelHandlers.delete(pathOrRefId);
  }

  private assertStorageOrBinaryCapability(session: ServerSessionContext, write = false): void {
    const hasStorage = hasProtocol(session.protocols, "aep-storage");
    const hasCoreBinary = session.capabilities.dataPlane?.binaryReferences === true;
    if (!hasStorage && !hasCoreBinary) {
      throw new AepError(
        AEP_ERROR_CODES.UNSUPPORTED_PROTOCOL,
        "aep-storage sub-protocol or dataPlane.binaryReferences is disabled for this session",
      );
    }
    if (write) {
      if (hasStorage && !hasProtocolFeature(session.protocols, "aep-storage", "putBinary")) {
        throw new AepError(
          AEP_ERROR_CODES.UNSUPPORTED_CAPABILITY,
          'Feature "putBinary" is disabled in aep-storage',
        );
      }
    } else if (hasStorage && !hasProtocolFeature(session.protocols, "aep-storage", "getBinary") && !hasCoreBinary) {
      throw new AepError(
        AEP_ERROR_CODES.UNSUPPORTED_CAPABILITY,
        'Feature "getBinary" is disabled in aep-storage',
      );
    }
  }

  async getBinary(
    params: GetBinaryParams,
    session: ServerSessionContext,
  ): Promise<GetBinaryResult> {
    this.assertStorageOrBinaryCapability(session, false);
    if (
      !params ||
      ((typeof params.refId !== "string" || params.refId.length === 0) &&
        (typeof params.path !== "string" || params.path.length === 0) &&
        (typeof params.uid !== "string" || params.uid.length === 0))
    ) {
      throw new AepError(
        AEP_ERROR_CODES.INVALID_PARAMS,
        "data.getBinary requires at least one of refId, path, or uid",
      );
    }

    let resolvedRefId = params.refId;
    let fallbackNode: AepNode | undefined;

    if (!resolvedRefId) {
      if (params.uid) {
        const byUid = this.treeStore.findNodeByUidInternal(params.uid);
        if (!byUid) {
          throw new AepError(AEP_ERROR_CODES.NODE_NOT_FOUND, `Node with uid "${params.uid}" not found`);
        }
        fallbackNode = byUid.node;
        resolvedRefId = byUid.node.state?.binaryRef?.refId ?? byUid.path;
      } else if (params.path) {
        if (!isValidPath(params.path) || params.path === "/") {
          throw new AepError(AEP_ERROR_CODES.INVALID_PATH, `Invalid path "${params.path}"`);
        }
        const found = this.treeStore.findNodeInternal(params.path);
        if (!found) {
          const moved = this.treeStore.resolveMove(params.path);
          if (moved && params.followMoves) {
            fallbackNode = this.treeStore.findNodeInternal(moved.toPath);
            resolvedRefId = fallbackNode?.state?.binaryRef?.refId ?? moved.toPath;
          } else if (moved) {
            throw new AepError(
              AEP_ERROR_CODES.NODE_MOVED,
              `Node at "${params.path}" moved to "${moved.toPath}"`,
              moved,
            );
          } else {
            throw new AepError(AEP_ERROR_CODES.NODE_NOT_FOUND, `Node not found at "${params.path}"`);
          }
        } else {
          fallbackNode = found;
          resolvedRefId = found.state?.binaryRef?.refId ?? params.path;
        }
      }
    }

    const entry = resolvedRefId ? this.binaries.get(resolvedRefId) : undefined;
    if (!entry) {
      if (fallbackNode?.state?.value !== undefined && typeof fallbackNode.state.value === "string") {
        const rawBytes = new TextEncoder().encode(fallbackNode.state.value);
        const sliced = sliceBytes(rawBytes, params.params);
        const mediaType =
          typeof fallbackNode.properties?.["mediaType"] === "string"
            ? fallbackNode.properties["mediaType"]
            : "text/plain";
        return {
          reference: {
            refId: resolvedRefId ?? fallbackNode.id,
            mediaType,
            sizeBytes: rawBytes.byteLength,
          },
          data: sliced,
        };
      }
      throw new AepError(
        AEP_ERROR_CODES.BINARY_NOT_FOUND,
        `BinaryRef "${resolvedRefId ?? params.path ?? params.uid}" not found`,
      );
    }

    const result = await entry.provider(params.params, session);
    if (result instanceof Uint8Array) {
      const sliced = sliceBytes(result, params.params);
      return {
        reference: {
          ...structuredClone(entry.reference),
          sizeBytes: entry.reference.sizeBytes ?? result.byteLength,
        },
        data: sliced,
      };
    }

    const sliced = sliceBytes(result.data, params.params);
    const mergedRef: BinaryRef = {
      ...structuredClone(entry.reference),
      ...result.reference,
      sizeBytes: result.reference?.sizeBytes ?? result.data.byteLength,
    };
    return {
      reference: mergedRef,
      data: sliced,
    };
  }

  async putBinary(
    params: PutBinaryParams,
    session: ServerSessionContext,
    callbacks?: {
      onNodeAdded?: (parentPath: Path, node: AepNode) => Promise<void>;
      onNodeUpdated?: (path: Path, node: AepNode) => Promise<void>;
    },
  ): Promise<PutBinaryResult> {
    this.assertStorageOrBinaryCapability(session, true);
    if (session.role === "observer") {
      throw new AepError(
        AEP_ERROR_CODES.READ_ONLY_SESSION,
        "Observer session cannot invoke data.putBinary",
      );
    }
    if (
      !params ||
      typeof params.path !== "string" ||
      !isValidPath(params.path) ||
      params.path === "/" ||
      typeof params.mediaType !== "string" ||
      !isValidMimeTypeTag(params.mediaType) ||
      !(params.data instanceof Uint8Array)
    ) {
      throw new AepError(
        AEP_ERROR_CODES.INVALID_PARAMS,
        "data.putBinary requires non-root path, valid mediaType, and Uint8Array data",
      );
    }

    if (this.putBinaryHandler) {
      return await this.putBinaryHandler(params, session);
    }

    const existing = this.treeStore.findNodeInternal(params.path);
    if (existing) {
      if (params.overwrite === false) {
        throw new AepError(
          AEP_ERROR_CODES.INVALID_PARAMS,
          `Object at "${params.path}" already exists and overwrite is false`,
        );
      }
      if (
        params.expectedRevision !== undefined &&
        existing.revision !== undefined &&
        params.expectedRevision !== existing.revision
      ) {
        throw new AepError(
          AEP_ERROR_CODES.REVISION_CONFLICT,
          `Revision conflict on "${params.path}": expected ${params.expectedRevision}, actual ${existing.revision}`,
        );
      }
      const refId = params.refId ?? existing.state?.binaryRef?.refId ?? `bin-${randomUUID()}`;
      const reference: BinaryRef = {
        refId,
        mediaType: params.mediaType,
        sizeBytes: params.data.byteLength,
      };
      this.registerBinary(reference, params.data);
      const updated = this.treeStore.updateNode(
        params.path,
        (prev) => ({
          ...prev,
          properties: {
            ...(prev.properties ?? {}),
            mediaType: params.mediaType,
            sizeBytes: params.data.byteLength,
          },
          state: {
            ...(prev.state ?? {}),
            binaryRef: reference,
          },
        }),
        session.capabilities,
      );
      await callbacks?.onNodeUpdated?.(params.path, updated);
      return {
        path: params.path,
        ...(updated.uid !== undefined ? { uid: updated.uid } : {}),
        reference,
        ...(updated.revision !== undefined ? { revision: updated.revision } : {}),
        writtenBytes: params.data.byteLength,
      };
    }

    const { parentPath, id } = splitParentPath(params.path);
    const refId = params.refId ?? `bin-${randomUUID()}`;
    const reference: BinaryRef = {
      refId,
      mediaType: params.mediaType,
      sizeBytes: params.data.byteLength,
    };
    this.registerBinary(reference, params.data);

    const newNode: ObjectNode = {
      id,
      uid: `uid-${randomUUID()}`,
      kind: "object",
      type: inferObjectType(params.mediaType),
      revision: 1,
      properties: {
        mediaType: params.mediaType,
        sizeBytes: params.data.byteLength,
      },
      state: {
        binaryRef: reference,
      },
    };
    const added = this.treeStore.addNode(parentPath, newNode, undefined, session.capabilities);
    await callbacks?.onNodeAdded?.(parentPath, added);
    return {
      path: params.path,
      ...(added.uid !== undefined ? { uid: added.uid } : {}),
      reference,
      ...(added.revision !== undefined ? { revision: added.revision } : {}),
      writtenBytes: params.data.byteLength,
    };
  }

  resolveChannelTarget(
    path?: Path,
    refId?: string,
    uid?: string,
    followMoves?: boolean,
  ): { path: Path; channel: ChannelNode } {
    if (
      (path === undefined || path === "") &&
      (refId === undefined || refId === "") &&
      (uid === undefined || uid === "")
    ) {
      throw new AepError(
        AEP_ERROR_CODES.INVALID_PARAMS,
        "At least one of path, uid, or refId MUST be provided",
      );
    }

    const shouldFollowMoves = uid !== undefined ? (followMoves ?? true) : (followMoves ?? false);

    let byUid: { path: Path; channel: ChannelNode } | undefined;
    if (uid !== undefined) {
      if (typeof uid !== "string" || uid.length === 0) {
        throw new AepError(AEP_ERROR_CODES.INVALID_PARAMS, "uid must be a non-empty string");
      }
      const found = this.treeStore.findNodeByUidInternal(uid);
      if (!found) {
        throw new AepError(AEP_ERROR_CODES.NODE_NOT_FOUND, `Channel with uid "${uid}" not found`);
      }
      if (found.node.kind !== "channel") {
        throw new AepError(
          AEP_ERROR_CODES.CHANNEL_NOT_FOUND,
          `Node with uid "${uid}" at "${found.path}" is not a channel`,
        );
      }
      byUid = { path: found.path, channel: found.node };
    }

    let byPath: { path: Path; channel: ChannelNode } | undefined;
    if (path !== undefined) {
      if (!isValidPath(path) || path === "/") {
        throw new AepError(AEP_ERROR_CODES.INVALID_PATH, `Invalid channel path: "${path}"`);
      }
      const node = this.treeStore.findNodeInternal(path);
      if (!node) {
        const moved = this.treeStore.resolveMove(path);
        if (moved) {
          if (shouldFollowMoves) {
            const relocated = this.treeStore.findNodeInternal(moved.toPath);
            if (relocated && relocated.kind === "channel") {
              byPath = { path: moved.toPath, channel: relocated };
            }
          } else {
            throw new AepError(
              AEP_ERROR_CODES.NODE_MOVED,
              `Channel at "${path}" moved to "${moved.toPath}"`,
              moved,
            );
          }
        }
        if (!byPath) {
          if (byUid && shouldFollowMoves) {
            byPath = byUid;
          } else {
            throw new AepError(
              AEP_ERROR_CODES.CHANNEL_NOT_FOUND,
              `Channel not found at path "${path}"`,
            );
          }
        }
      } else if (node.kind !== "channel") {
        throw new AepError(
          AEP_ERROR_CODES.CHANNEL_NOT_FOUND,
          `Node at path "${path}" is not a channel`,
        );
      } else {
        byPath = { path, channel: node };
      }
    }

    let byRef: { path: Path; channel: ChannelNode } | undefined;
    if (refId !== undefined) {
      if (typeof refId !== "string" || refId.length === 0) {
        throw new AepError(AEP_ERROR_CODES.INVALID_PARAMS, "refId must be a non-empty string");
      }
      const found = findChannelByRefId(this.treeStore.getRawBody(), refId);
      if (found) {
        byRef = { path: found.path, channel: found.node };
      } else if (isValidPath(refId) && refId !== "/") {
        const fallback = this.treeStore.findNodeInternal(refId);
        if (fallback && fallback.kind === "channel") {
          byRef = { path: refId, channel: fallback };
        }
      }
      if (!byRef) {
        throw new AepError(
          AEP_ERROR_CODES.CHANNEL_NOT_FOUND,
          `Channel StreamRef "${refId}" not found`,
        );
      }
    }

    const targets = [byPath, byUid, byRef].filter(
      (t): t is { path: Path; channel: ChannelNode } => t !== undefined,
    );
    const primary = targets[0]!;
    for (let i = 1; i < targets.length; i += 1) {
      if (targets[i]!.path !== primary.path) {
        throw new AepError(
          AEP_ERROR_CODES.INVALID_PARAMS,
          `Channel targets resolve to different channels ("${primary.path}" vs "${targets[i]!.path}")`,
        );
      }
    }

    return primary;
  }

  private lookupHandler(path: Path, refId?: string): ServerChannelHandler | undefined {
    return this.channelHandlers.get(path) ?? (refId ? this.channelHandlers.get(refId) : undefined);
  }

  getSubscription(subscriptionId: string): { path: Path; channel: ChannelNode; sessionId: string } | undefined {
    const sub = this.subscriptions.get(subscriptionId);
    if (!sub || sub.closed) {
      return undefined;
    }
    return { path: sub.path, channel: sub.channel, sessionId: sub.session.sessionId };
  }

  relocatePath(fromPath: Path, toPath: Path): void {
    for (const sub of this.subscriptions.values()) {
      if (isPathWithin(sub.path, fromPath)) {
        const rebased = rebasePath(sub.path, fromPath, toPath);
        if (rebased) {
          sub.path = rebased;
        }
      }
    }
  }

  async openChannel(
    params: ChannelOpenParams,
    session: ServerSessionContext,
    emit: (method: string, payload: unknown) => Promise<void>,
  ): Promise<ChannelOpenResult> {
    if (!hasProtocol(session.protocols, "aep-stream")) {
      throw new AepError(
        AEP_ERROR_CODES.UNSUPPORTED_PROTOCOL,
        'Streaming channels require "aep-stream" sub-protocol',
      );
    }
    if (
      !session.capabilities.nodeKinds.includes("channel") ||
      session.capabilities.dataPlane?.streamReferences === false
    ) {
      throw new AepError(
        AEP_ERROR_CODES.UNSUPPORTED_CAPABILITY,
        "Streaming channels are not supported in the negotiated capabilities",
      );
    }

    const { path, channel } = this.resolveChannelTarget(
      params?.path,
      params?.refId,
      params?.uid,
      params?.followMoves,
    );

    if (!hasProtocolFeature(session.protocols, "aep-stream", channel.direction)) {
      throw new AepError(
        AEP_ERROR_CODES.UNSUPPORTED_CAPABILITY,
        `Channel direction "${channel.direction}" is outside negotiated aep-stream features`,
      );
    }
    if (
      channel.deliveryMode === "stream+seek" &&
      !hasProtocolFeature(session.protocols, "aep-stream", "seek")
    ) {
      throw new AepError(
        AEP_ERROR_CODES.UNSUPPORTED_CAPABILITY,
        `Channel deliveryMode "${channel.deliveryMode}" is outside negotiated aep-stream features`,
      );
    }
    const payloadMode: PayloadMode = channel.payloadMode ?? "binary";
    if (!hasProtocolFeature(session.protocols, "aep-stream", payloadMode)) {
      throw new AepError(
        AEP_ERROR_CODES.UNSUPPORTED_CAPABILITY,
        `Channel payloadMode "${payloadMode}" is outside negotiated aep-stream features`,
      );
    }

    if (session.role === "observer") {
      if (channel.direction === "act") {
        throw new AepError(
          AEP_ERROR_CODES.READ_ONLY_SESSION,
          `Observer session cannot open "act" channel "${path}"`,
        );
      }
      if (
        channel.direction === "duplex" &&
        session.capabilities.sessions?.allowObserverStreams === false
      ) {
        throw new AepError(
          AEP_ERROR_CODES.READ_ONLY_SESSION,
          `Observer session cannot subscribe to "duplex" channel "${path}"`,
        );
      }
    }

    const reference: StreamRef = channel.streamRef
      ? structuredClone(channel.streamRef)
      : {
          refId: path,
          mediaType: channel.mediaType,
        };

    const subscriptionId = `sub-${randomUUID()}`;
    const handler = this.lookupHandler(path, reference.refId);

    const sub: ActiveSubscription = {
      subscriptionId,
      path,
      channel,
      reference,
      payloadMode,
      session,
      params: params?.params,
      handler,
      emit,
      sequence: 0,
      ready: false,
      detached: false,
      pendingNotifications: [],
      chunkHistory: [],
      closed: false,
      ctx: null as unknown as ChannelSubscriptionContext,
    };

    const ctx: ChannelSubscriptionContext = {
      subscriptionId,
      get path() {
        return sub.path;
      },
      channel,
      reference,
      payloadMode,
      session,
      params: params?.params,
      sendChunk: async (chunk) => {
        if (sub.closed) {
          return;
        }
        if (channel.direction === "act") {
          throw new AepError(
            AEP_ERROR_CODES.DIRECTION_MISMATCH,
            `Cannot push server chunks on "act"-only channel "${sub.path}"`,
          );
        }
        if (sub.payloadMode === "binary") {
          if (!(chunk.data instanceof Uint8Array) || chunk.event !== undefined) {
            throw new AepError(
              AEP_ERROR_CODES.PAYLOAD_MODE_MISMATCH,
              `Binary channel "${sub.path}" requires Uint8Array data without event`,
            );
          }
        } else {
          if (!isValidChannelEvent(chunk.event) || chunk.data !== undefined) {
            throw new AepError(
              AEP_ERROR_CODES.PAYLOAD_MODE_MISMATCH,
              `Event channel "${sub.path}" requires ChannelEvent in event without data`,
            );
          }
          const filterNames = sub.params?.eventFilter?.names;
          if (filterNames && filterNames.length > 0) {
            if (!chunk.event.name || !filterNames.includes(chunk.event.name)) {
              return;
            }
          }
        }

        sub.sequence += 1;
        const payload: ChannelChunkParams = {
          subscriptionId: sub.subscriptionId,
          refId: sub.reference.refId,
          sequence: sub.sequence,
          timestamp: chunk.timestamp ?? new Date().toISOString(),
          mediaType: chunk.mediaType ?? sub.channel.mediaType,
          ...(chunk.offset !== undefined ? { offset: chunk.offset } : {}),
          ...(chunk.data !== undefined ? { data: chunk.data } : {}),
          ...(chunk.event !== undefined ? { event: structuredClone(chunk.event) } : {}),
          ...(chunk.isFinal !== undefined ? { isFinal: chunk.isFinal } : {}),
        };
        sub.chunkHistory.push(payload);
        if (sub.chunkHistory.length > MAX_CHUNK_HISTORY) {
          sub.chunkHistory.shift();
        }
        if (!sub.ready || sub.detached) {
          if (!sub.ready) {
            sub.pendingNotifications.push({ method: "channel.chunk", payload });
          }
          return;
        }
        await sub.emit("channel.chunk", payload);
      },
      close: async (reason?: string) => {
        await this.closeSubscriptionByServer(sub.subscriptionId, reason);
      },
    };
    sub.ctx = ctx;

    this.subscriptions.set(subscriptionId, sub);

    if (handler?.onOpen) {
      try {
        await handler.onOpen(ctx);
      } catch (err) {
        this.subscriptions.delete(subscriptionId);
        sub.closed = true;
        throw err;
      }
    }

    return {
      subscriptionId,
      path,
      resolvedPath: path,
      reference: structuredClone(reference),
      direction: channel.direction,
      payloadMode,
    };
  }

  async configureChannel(
    params: ChannelConfigureParams,
    session: ServerSessionContext,
    onNodeUpdated?: (path: Path, node: AepNode) => Promise<void>,
  ): Promise<ChannelConfigureResult> {
    if (!hasProtocol(session.protocols, "aep-stream")) {
      throw new AepError(
        AEP_ERROR_CODES.UNSUPPORTED_PROTOCOL,
        'channel.configure requires "aep-stream" sub-protocol',
      );
    }
    if (!hasProtocolFeature(session.protocols, "aep-stream", "configure")) {
      throw new AepError(
        AEP_ERROR_CODES.UNSUPPORTED_CAPABILITY,
        'Feature "configure" is disabled in aep-stream',
      );
    }
    if (session.role === "observer") {
      throw new AepError(
        AEP_ERROR_CODES.READ_ONLY_SESSION,
        "Observer session cannot invoke channel.configure",
      );
    }
    if (!params || !params.params || typeof params.params !== "object") {
      throw new AepError(AEP_ERROR_CODES.INVALID_PARAMS, "channel.configure requires params object");
    }

    const p = params.params;
    if (p.volume !== undefined && (typeof p.volume !== "number" || p.volume < 0 || p.volume > 1)) {
      throw new AepError(AEP_ERROR_CODES.INVALID_PARAMS, "volume must be between 0.0 and 1.0");
    }
    if (
      p.quality !== undefined &&
      (typeof p.quality !== "number" || !Number.isInteger(p.quality) || p.quality < 1 || p.quality > 100)
    ) {
      throw new AepError(AEP_ERROR_CODES.INVALID_PARAMS, "quality must be an integer between 1 and 100");
    }

    let targetPath: Path;
    let channel: ChannelNode;
    let sub: ActiveSubscription | undefined;

    if (params.subscriptionId) {
      sub = this.subscriptions.get(params.subscriptionId);
      if (!sub || sub.closed || sub.session.sessionId !== session.sessionId) {
        throw new AepError(
          AEP_ERROR_CODES.CHANNEL_NOT_FOUND,
          `Active subscription "${params.subscriptionId}" not found`,
        );
      }
      targetPath = sub.path;
      channel = sub.channel;
    } else {
      const resolved = this.resolveChannelTarget(params.path, undefined, params.uid, true);
      targetPath = resolved.path;
      channel = resolved.channel;
    }

    if (sub && p.eventFilter !== undefined) {
      sub.params = { ...(sub.params ?? {}), eventFilter: p.eventFilter };
    }

    const handler = sub?.handler ?? this.lookupHandler(targetPath, channel.streamRef?.refId);
    const handlerApplied = handler?.onConfigure
      ? await handler.onConfigure(p, channel, session, sub?.ctx)
      : undefined;

    const applied: Record<string, AepValue> = {};
    for (const [k, v] of Object.entries(p)) {
      if (v !== undefined) {
        applied[k] = structuredClone(v) as AepValue;
      }
    }
    if (handlerApplied) {
      Object.assign(applied, handlerApplied);
    }

    const updated = this.treeStore.updateNode(
      targetPath,
      (prev) => {
        const nextState: Record<string, AepValue> = {
          ...((prev.state as Record<string, AepValue> | undefined) ?? {}),
        };
        for (const [k, v] of Object.entries(applied)) {
          if (k === "eventFilter" || k === "codec") {
            continue;
          }
          if (v === null) {
            delete nextState[k];
          } else {
            nextState[k] = v;
          }
        }
        return {
          ...prev,
          state: nextState,
        };
      },
      session.capabilities,
    );
    if (sub) {
      sub.channel = updated as ChannelNode;
    }
    await onNodeUpdated?.(targetPath, updated);

    return {
      applied,
      ...(updated.revision !== undefined ? { revision: updated.revision } : {}),
    };
  }

  async sendChannel(
    params: ChannelSendParams,
    session: ServerSessionContext,
  ): Promise<ChannelSendResult> {
    if (!params || typeof params.subscriptionId !== "string") {
      throw new AepError(
        AEP_ERROR_CODES.INVALID_PARAMS,
        "channel.send requires subscriptionId",
      );
    }

    const sub = this.subscriptions.get(params.subscriptionId);
    if (!sub || sub.closed || sub.session.sessionId !== session.sessionId) {
      throw new AepError(
        AEP_ERROR_CODES.CHANNEL_NOT_FOUND,
        `Active subscription "${params.subscriptionId}" not found`,
      );
    }

    if (session.role === "observer") {
      throw new AepError(
        AEP_ERROR_CODES.READ_ONLY_SESSION,
        "Observer session cannot send frames on a channel",
      );
    }

    if (sub.channel.direction === "sense") {
      throw new AepError(
        AEP_ERROR_CODES.DIRECTION_MISMATCH,
        `Cannot call channel.send on "sense"-only channel "${sub.path}"`,
      );
    }

    if (sub.payloadMode === "binary") {
      if (!(params.data instanceof Uint8Array) || params.event !== undefined) {
        throw new AepError(
          AEP_ERROR_CODES.PAYLOAD_MODE_MISMATCH,
          `Binary channel "${sub.path}" requires data and MUST NOT include event`,
        );
      }
    } else {
      if (!isValidChannelEvent(params.event) || params.data !== undefined) {
        throw new AepError(
          AEP_ERROR_CODES.PAYLOAD_MODE_MISMATCH,
          `Event channel "${sub.path}" requires event and MUST NOT include data`,
        );
      }
    }

    if (sub.handler?.onSend) {
      const res = await sub.handler.onSend(params, sub.ctx);
      return {
        accepted: res?.accepted ?? true,
        ...(res?.sequence !== undefined
          ? { sequence: res.sequence }
          : params.sequence !== undefined
            ? { sequence: params.sequence }
            : {}),
      };
    }

    return {
      accepted: true,
      ...(params.sequence !== undefined ? { sequence: params.sequence } : {}),
    };
  }

  async seekChannel(
    params: ChannelSeekParams,
    session: ServerSessionContext,
  ): Promise<ChannelSeekResult> {
    if (!hasProtocol(session.protocols, "aep-stream")) {
      throw new AepError(
        AEP_ERROR_CODES.UNSUPPORTED_PROTOCOL,
        'channel.seek requires "aep-stream" sub-protocol',
      );
    }
    if (
      !params ||
      typeof params.subscriptionId !== "string" ||
      typeof params.offset !== "number" ||
      !Number.isFinite(params.offset)
    ) {
      throw new AepError(
        AEP_ERROR_CODES.INVALID_PARAMS,
        "channel.seek requires subscriptionId and finite numeric offset",
      );
    }

    const sub = this.subscriptions.get(params.subscriptionId);
    if (!sub || sub.closed || sub.session.sessionId !== session.sessionId) {
      throw new AepError(
        AEP_ERROR_CODES.CHANNEL_NOT_FOUND,
        `Active subscription "${params.subscriptionId}" not found`,
      );
    }

    if (
      !hasProtocolFeature(session.protocols, "aep-stream", "seek") ||
      session.capabilities.dataPlane?.seek === false ||
      sub.channel.deliveryMode !== "stream+seek" ||
      sub.reference.seek?.seekable === false
    ) {
      throw new AepError(
        AEP_ERROR_CODES.UNSUPPORTED_CAPABILITY,
        `Channel "${sub.path}" does not support seek`,
      );
    }

    if (sub.handler?.onSeek) {
      const res = await sub.handler.onSeek(params, sub.ctx);
      const unit = res?.unit ?? params.unit ?? sub.reference.seek?.unit;
      return {
        subscriptionId: sub.subscriptionId,
        offset: res?.offset ?? params.offset,
        ...(unit !== undefined ? { unit } : {}),
      };
    }

    const unit = params.unit ?? sub.reference.seek?.unit;
    return {
      subscriptionId: sub.subscriptionId,
      offset: params.offset,
      ...(unit !== undefined ? { unit } : {}),
    };
  }

  async sampleChannel(
    params: ChannelSampleParams,
    session: ServerSessionContext,
  ): Promise<ChannelSampleResult> {
    if (!hasProtocol(session.protocols, "aep-stream")) {
      throw new AepError(
        AEP_ERROR_CODES.UNSUPPORTED_PROTOCOL,
        'channel.sample requires "aep-stream" sub-protocol',
      );
    }
    if (
      !hasProtocolFeature(session.protocols, "aep-stream", "sample") ||
      session.capabilities.dataPlane?.sample === false
    ) {
      throw new AepError(
        AEP_ERROR_CODES.UNSUPPORTED_CAPABILITY,
        "channel.sample capability is disabled for this session",
      );
    }
    if (!params || typeof params.offset !== "number" || !Number.isFinite(params.offset)) {
      throw new AepError(
        AEP_ERROR_CODES.INVALID_PARAMS,
        "channel.sample requires a finite numeric offset",
      );
    }

    const { path, channel } = this.resolveChannelTarget(
      params.path,
      params.refId,
      params.uid,
      params.followMoves,
    );
    if (channel.deliveryMode !== "stream+seek" || channel.streamRef?.seek?.seekable === false) {
      throw new AepError(
        AEP_ERROR_CODES.UNSUPPORTED_CAPABILITY,
        `Channel "${path}" does not support stream+seek sampling`,
      );
    }

    const reference: StreamRef = channel.streamRef
      ? structuredClone(channel.streamRef)
      : { refId: path, mediaType: channel.mediaType };
    const handler = this.lookupHandler(path, reference.refId);
    if (!handler?.onSample) {
      throw new AepError(
        AEP_ERROR_CODES.UNSUPPORTED_CAPABILITY,
        `Channel "${path}" has no sample provider registered`,
      );
    }

    const sampled = await handler.onSample(params, channel, session);
    const payloadMode: PayloadMode = channel.payloadMode ?? "binary";
    if (payloadMode === "binary" && (!(sampled.data instanceof Uint8Array) || sampled.event !== undefined)) {
      throw new AepError(
        AEP_ERROR_CODES.PAYLOAD_MODE_MISMATCH,
        `Binary channel "${path}" sample must return data without event`,
      );
    }
    if (payloadMode === "event" && (!isValidChannelEvent(sampled.event) || sampled.data !== undefined)) {
      throw new AepError(
        AEP_ERROR_CODES.PAYLOAD_MODE_MISMATCH,
        `Event channel "${path}" sample must return event without data`,
      );
    }
    const unit = sampled.unit ?? params.unit ?? reference.seek?.unit;

    return {
      reference,
      resolvedPath: path,
      offset: sampled.offset ?? params.offset,
      ...(unit !== undefined ? { unit } : {}),
      mediaType: sampled.mediaType ?? channel.mediaType,
      ...(sampled.timestamp !== undefined ? { timestamp: sampled.timestamp } : {}),
      ...(sampled.data !== undefined ? { data: sampled.data } : {}),
      ...(sampled.event !== undefined ? { event: structuredClone(sampled.event) } : {}),
    };
  }

  async closeChannel(
    subscriptionId: string,
    sessionId: string,
  ): Promise<{ closed: boolean; subscriptionId: string }> {
    const sub = this.subscriptions.get(subscriptionId);
    if (!sub || sub.session.sessionId !== sessionId) {
      throw new AepError(
        AEP_ERROR_CODES.CHANNEL_NOT_FOUND,
        `Active subscription "${subscriptionId}" not found`,
      );
    }
    this.subscriptions.delete(subscriptionId);
    if (!sub.closed) {
      sub.closed = true;
      if (sub.handler?.onClose) {
        await sub.handler.onClose(sub.ctx);
      }
    }
    return { closed: true, subscriptionId };
  }

  async activateSubscription(subscriptionId: string): Promise<void> {
    const sub = this.subscriptions.get(subscriptionId);
    if (!sub || sub.ready) {
      return;
    }
    sub.ready = true;
    const queued = sub.pendingNotifications.splice(0, sub.pendingNotifications.length);
    for (const item of queued) {
      try {
        await sub.emit(item.method, item.payload);
      } catch {
        // Ignore notification failure if session disconnected
      }
    }
    if (sub.closed) {
      this.subscriptions.delete(subscriptionId);
    }
  }

  async closeSubscriptionByServer(subscriptionId: string, reason?: string): Promise<void> {
    const sub = this.subscriptions.get(subscriptionId);
    if (!sub || sub.closed) {
      return;
    }
    sub.closed = true;
    if (sub.ready) {
      this.subscriptions.delete(subscriptionId);
    }
    if (sub.handler?.onClose) {
      try {
        await sub.handler.onClose(sub.ctx);
      } catch {
        // Ignore handler teardown error
      }
    }
    const payload = {
      subscriptionId: sub.subscriptionId,
      refId: sub.reference.refId,
      ...(reason !== undefined ? { reason } : {}),
    };
    if (!sub.ready) {
      sub.pendingNotifications.push({ method: "channel.closed", payload });
      return;
    }
    if (sub.detached) {
      return;
    }
    try {
      await sub.emit("channel.closed", payload);
    } catch {
      // Ignore notification failure if session disconnected
    }
  }

  async publishChannelChunk(pathOrRefId: string, chunk: ChannelChunkInput): Promise<void> {
    const targets: ActiveSubscription[] = [];
    for (const sub of this.subscriptions.values()) {
      if (
        !sub.closed &&
        sub.channel.direction !== "act" &&
        (sub.path === pathOrRefId || sub.reference.refId === pathOrRefId)
      ) {
        targets.push(sub);
      }
    }
    await Promise.all(targets.map((sub) => sub.ctx.sendChunk(chunk)));
  }

  async pushSubscriptionChunk(subscriptionId: string, chunk: ChannelChunkInput): Promise<void> {
    const sub = this.subscriptions.get(subscriptionId);
    if (!sub || sub.closed) {
      throw new AepError(
        AEP_ERROR_CODES.CHANNEL_NOT_FOUND,
        `Active subscription "${subscriptionId}" not found`,
      );
    }
    await sub.ctx.sendChunk(chunk);
  }

  detachSessionSubscriptions(sessionId: string): void {
    for (const sub of this.subscriptions.values()) {
      if (sub.session.sessionId === sessionId) {
        sub.detached = true;
      }
    }
  }

  async rebindSessionSubscriptions(
    sessionId: string,
    newEmit: (method: string, payload: unknown) => Promise<void>,
    requested?: Array<{ subscriptionId: string; lastSequence?: number }>,
  ): Promise<ResumedSubscriptionStatus[]> {
    const results: ResumedSubscriptionStatus[] = [];
    const byId = new Map<string, ActiveSubscription>();
    for (const sub of this.subscriptions.values()) {
      if (sub.session.sessionId === sessionId && !sub.closed) {
        sub.emit = newEmit;
        sub.detached = false;
        sub.ready = true;
        byId.set(sub.subscriptionId, sub);
      }
    }

    const targets: Array<{ subscriptionId: string; lastSequence?: number }> =
      requested ?? [...byId.keys()].map((subscriptionId) => ({ subscriptionId }));
    for (const item of targets) {
      const sub = byId.get(item.subscriptionId);
      if (!sub) {
        results.push({ subscriptionId: item.subscriptionId, status: "closed" });
        continue;
      }
      const lastSeq = item.lastSequence ?? sub.sequence;
      if (lastSeq >= sub.sequence) {
        results.push({ subscriptionId: item.subscriptionId, status: "resumed" });
        continue;
      }
      const earliest = sub.chunkHistory[0]?.sequence;
      if (earliest !== undefined && lastSeq + 1 < earliest) {
        results.push({ subscriptionId: item.subscriptionId, status: "resync_required" });
        continue;
      }
      const missing = sub.chunkHistory.filter((c) => c.sequence > lastSeq);
      for (const chunk of missing) {
        await newEmit("channel.chunk", chunk);
      }
      results.push({ subscriptionId: item.subscriptionId, status: "resumed" });
    }
    return results;
  }

  async closeSessionSubscriptions(sessionId: string): Promise<void> {
    const owned = [...this.subscriptions.values()].filter((s) => s.session.sessionId === sessionId);
    for (const sub of owned) {
      this.subscriptions.delete(sub.subscriptionId);
      if (!sub.closed) {
        sub.closed = true;
        if (sub.handler?.onClose) {
          try {
            await sub.handler.onClose(sub.ctx);
          } catch {
            // Ignore cleanup errors
          }
        }
      }
    }
  }
}
