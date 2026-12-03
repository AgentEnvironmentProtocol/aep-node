import {
  AEP_PROTOCOL_VERSION,
  type CapabilitiesObject,
  type NodeKind,
  type ProtocolDescriptor,
  type ProtocolId,
  type ProtocolMap,
  type RenderFidelity,
  type SuiteProfileName,
} from "./types.js";

export const ALL_PROTOCOL_IDS: readonly ProtocolId[] = [
  "aep-core",
  "aep-mesh",
  "aep-stream",
  "aep-ui",
  "aep-render",
  "aep-terminal",
  "aep-storage",
  "aep-db",
  "aep-script",
  "aep-identity",
  "aep-access",
] as const;

export const PROTOCOL_DEFAULT_FEATURES: Record<ProtocolId, readonly string[]> = {
  "aep-core": [
    "treeQuery",
    "loadChildren",
    "leases",
    "optimisticConcurrency",
    "standardizedVerbs",
    "approvalHooks",
  ],
  "aep-mesh": [
    "dag",
    "priorNodes",
    "downstreamExport",
    "dynamicMount",
    "pushMount",
    "siblings",
    "brokeredPeer",
  ],
  "aep-stream": [
    "binary",
    "event",
    "sense",
    "act",
    "duplex",
    "seek",
    "sample",
    "configure",
    "graphicsOps",
    "recordingShortcuts",
  ],
  "aep-ui": [
    "renderMinimal",
    "renderExpress",
    "renderFull",
    "crop",
    "resize",
    "quality",
    "annotatePaths",
    "clientMinimalSynth",
  ],
  "aep-render": [
    "boxLayout",
    "semanticTokens",
    "universalViews",
    "navigation",
    "liveDiff",
    "svgTarget",
    "textTarget",
    "rasterTarget",
    "hitTesting",
  ],
  "aep-terminal": [
    "commandBlocks",
    "charGrid",
    "ptyStream",
    "signals",
    "resize",
    "shellIntegration",
  ],
  "aep-storage": [
    "getBinary",
    "putBinary",
    "directories",
    "prefixTrees",
    "substructures",
    "bidirectionalExchange",
  ],
  "aep-db": [
    "relational",
    "document",
    "keyval",
    "schemaDefs",
    "partialView",
    "queryNodes",
    "writeDml",
  ],
  "aep-script": [
    "wasm",
    "js",
    "serverExec",
    "clientExec",
    "defineMethod",
    "streamBinding",
  ],
  "aep-identity": [
    "agentKeys",
    "did",
    "delegationChains",
    "attenuation",
    "sessionBinding",
    "peerAttestation",
  ],
  "aep-access": [
    "localPolicy",
    "remoteResolver",
    "batchCheck",
    "lineageRules",
    "approvalWorkflows",
    "policyAdmin",
  ],
};

function makeProtocolDescriptor(id: ProtocolId, features?: readonly string[]): ProtocolDescriptor {
  return {
    version: AEP_PROTOCOL_VERSION,
    features: features ? [...features] : [...PROTOCOL_DEFAULT_FEATURES[id]],
  };
}

function makeProtocolMap(ids: readonly ProtocolId[]): ProtocolMap {
  const map: ProtocolMap = {};
  for (const id of ids) {
    map[id] = makeProtocolDescriptor(id);
  }
  return map;
}

export interface SuiteProfileDefinition {
  profile: SuiteProfileName;
  protocols: ProtocolMap;
  capabilities: CapabilitiesObject;
}

const ALL_NODE_KINDS: NodeKind[] = [
  "ou",
  "interface",
  "api",
  "endpoint",
  "database",
  "data",
  "object",
  "structure",
  "component",
  "document",
  "view",
  "editable",
  "control",
  "channel",
];

export const AEP_MINIMAL_PROFILE: SuiteProfileDefinition = {
  profile: "aep-minimal",
  protocols: makeProtocolMap(["aep-core"]),
  capabilities: {
    profile: "aep-minimal",
    nodeKinds: ["ou", "api", "endpoint", "data"],
    queries: {
      treeQuery: true,
      loadChildren: true,
      typeWildcards: true,
      localityFilter: true,
    },
    sessions: {
      policy: "single-controller",
      allowObserverStreams: false,
      leases: false,
      optimisticConcurrency: true,
    },
    resumption: {
      enabled: false,
    },
    dataPlane: {
      binaryReferences: false,
      streamReferences: false,
      seek: false,
      sample: false,
    },
    security: {
      mode: "unauthenticated",
      supportedModes: ["unauthenticated", "bearer", "api-key"],
      elevation: false,
      authorizationHook: "none",
      approvalHook: false,
      reserved: true,
    },
  },
};

export const AEP_HEADLESS_PROFILE: SuiteProfileDefinition = {
  profile: "aep-headless",
  protocols: makeProtocolMap(["aep-core", "aep-storage", "aep-db"]),
  capabilities: {
    profile: "aep-headless",
    nodeKinds: ["ou", "api", "endpoint", "database", "data", "object"],
    queries: {
      treeQuery: true,
      loadChildren: true,
      typeWildcards: true,
      localityFilter: true,
    },
    sessions: {
      policy: "multi-controller",
      allowObserverStreams: false,
      leases: true,
      optimisticConcurrency: true,
    },
    resumption: {
      enabled: true,
      replayWindowEvents: 1000,
      sessionTtlMs: 300_000,
    },
    dataPlane: {
      binaryReferences: true,
      streamReferences: false,
      seek: false,
      sample: false,
    },
    security: {
      mode: "unauthenticated",
      supportedModes: ["unauthenticated", "mtls", "os-peer", "bearer", "api-key", "challenge-response"],
      elevation: true,
      authorizationHook: "none",
      approvalHook: true,
      reserved: true,
    },
  },
};

export const AEP_INTERACTIVE_PROFILE: SuiteProfileDefinition = {
  profile: "aep-interactive",
  protocols: makeProtocolMap(["aep-core", "aep-ui", "aep-stream", "aep-storage"]),
  capabilities: {
    profile: "aep-interactive",
    nodeKinds: [
      "ou",
      "interface",
      "api",
      "endpoint",
      "data",
      "object",
      "structure",
      "component",
      "document",
      "view",
      "editable",
      "control",
      "channel",
    ],
    queries: {
      treeQuery: true,
      loadChildren: true,
      typeWildcards: true,
      localityFilter: true,
    },
    sessions: {
      policy: "single-controller",
      allowObserverStreams: true,
      leases: true,
      optimisticConcurrency: true,
    },
    resumption: {
      enabled: true,
      replayWindowEvents: 1000,
      sessionTtlMs: 300_000,
    },
    dataPlane: {
      binaryReferences: true,
      streamReferences: true,
      seek: true,
      sample: true,
    },
    rendering: {
      fidelities: ["minimal", "express", "full"],
      formats: ["image/svg+xml", "image/png", "image/jpeg", "image/webp", "text/x-aep-layout"],
      pathAnnotations: true,
    },
    security: {
      mode: "unauthenticated",
      supportedModes: ["unauthenticated", "mtls", "os-peer", "bearer", "api-key", "challenge-response"],
      elevation: true,
      authorizationHook: "none",
      approvalHook: true,
      reserved: true,
    },
  },
};

export const AEP_BROWSER_PROFILE: SuiteProfileDefinition = {
  profile: "aep-browser",
  protocols: makeProtocolMap(["aep-core", "aep-stream", "aep-render", "aep-ui", "aep-terminal", "aep-storage", "aep-db"]),
  capabilities: {
    profile: "aep-browser",
    nodeKinds: [...ALL_NODE_KINDS],
    queries: {
      treeQuery: true,
      loadChildren: true,
      typeWildcards: true,
      localityFilter: true,
    },
    sessions: {
      policy: "multi-controller",
      allowObserverStreams: true,
      leases: true,
      optimisticConcurrency: true,
    },
    resumption: {
      enabled: true,
      replayWindowEvents: 1000,
      sessionTtlMs: 300_000,
    },
    dataPlane: {
      binaryReferences: true,
      streamReferences: false,
      seek: false,
      sample: false,
    },
    rendering: {
      fidelities: ["minimal", "express", "full"],
      formats: ["image/svg+xml", "image/png", "image/jpeg", "image/webp", "text/x-aep-layout"],
      pathAnnotations: true,
    },
    security: {
      mode: "unauthenticated",
      supportedModes: ["unauthenticated", "mtls", "os-peer", "bearer", "api-key", "challenge-response"],
      elevation: true,
      authorizationHook: "none",
      approvalHook: true,
      reserved: true,
    },
  },
};

export const AEP_FULL_PROFILE: SuiteProfileDefinition = {
  profile: "aep-full",
  protocols: makeProtocolMap(ALL_PROTOCOL_IDS),
  capabilities: {
    profile: "aep-full",
    nodeKinds: [...ALL_NODE_KINDS],
    queries: {
      treeQuery: true,
      loadChildren: true,
      typeWildcards: true,
      localityFilter: true,
    },
    sessions: {
      policy: "multi-controller",
      allowObserverStreams: true,
      leases: true,
      optimisticConcurrency: true,
    },
    resumption: {
      enabled: true,
      replayWindowEvents: 1000,
      sessionTtlMs: 300_000,
    },
    dataPlane: {
      binaryReferences: true,
      streamReferences: true,
      seek: true,
      sample: true,
    },
    rendering: {
      fidelities: ["minimal", "express", "full"],
      formats: ["image/svg+xml", "image/png", "image/jpeg", "image/webp", "text/x-aep-layout"],
      pathAnnotations: true,
    },
    security: {
      mode: "unauthenticated",
      supportedModes: ["unauthenticated", "mtls", "os-peer", "bearer", "api-key", "challenge-response"],
      elevation: true,
      authorizationHook: "none",
      approvalHook: true,
      reserved: true,
    },
  },
};

export const AEP_SUITE_PROFILES: Record<SuiteProfileName, SuiteProfileDefinition> = {
  "aep-minimal": AEP_MINIMAL_PROFILE,
  "aep-headless": AEP_HEADLESS_PROFILE,
  "aep-interactive": AEP_INTERACTIVE_PROFILE,
  "aep-browser": AEP_BROWSER_PROFILE,
  "aep-full": AEP_FULL_PROFILE,
};

function isSuiteProfileName(name: string | undefined): name is SuiteProfileName {
  return (
    name === "aep-minimal" ||
    name === "aep-headless" ||
    name === "aep-interactive" ||
    name === "aep-browser" ||
    name === "aep-full"
  );
}

function cloneCapabilities(caps: CapabilitiesObject): CapabilitiesObject {
  return structuredClone(caps);
}

export function buildProtocols(
  profileOrProtocols?: SuiteProfileName | ProtocolMap,
  overrides?: ProtocolMap,
): ProtocolMap {
  let base: ProtocolMap;
  if (typeof profileOrProtocols === "string" && isSuiteProfileName(profileOrProtocols)) {
    base = structuredClone(AEP_SUITE_PROFILES[profileOrProtocols].protocols);
  } else if (profileOrProtocols && typeof profileOrProtocols === "object") {
    base = structuredClone(profileOrProtocols);
  } else {
    base = structuredClone(AEP_FULL_PROFILE.protocols);
  }

  if (!base["aep-core"]) {
    base["aep-core"] = makeProtocolDescriptor("aep-core");
  }

  if (overrides) {
    for (const [id, desc] of Object.entries(overrides)) {
      if (desc === undefined) {
        delete base[id];
      } else {
        base[id] = {
          version: desc.version || AEP_PROTOCOL_VERSION,
          features: [...desc.features],
        };
      }
    }
  }

  return base;
}

export function negotiateProtocols(
  serverProtocols: ProtocolMap,
  clientProtocols?: ProtocolMap,
): ProtocolMap {
  if (!clientProtocols) {
    return structuredClone(serverProtocols);
  }
  const negotiated: ProtocolMap = {};
  for (const [id, serverDesc] of Object.entries(serverProtocols)) {
    if (!serverDesc) {
      continue;
    }
    const clientDesc = clientProtocols[id];
    if (!clientDesc) {
      continue;
    }
    const clientFeatures = new Set(clientDesc.features);
    negotiated[id] = {
      version: serverDesc.version,
      features: serverDesc.features.filter((f) => clientFeatures.has(f)),
    };
  }
  if (!negotiated["aep-core"] && serverProtocols["aep-core"]) {
    const sCore = serverProtocols["aep-core"];
    negotiated["aep-core"] = {
      version: sCore.version,
      features: [...sCore.features],
    };
  }
  return negotiated;
}

export function hasProtocol(protocols: ProtocolMap | undefined, id: ProtocolId): boolean {
  return Boolean(protocols && protocols[id]);
}

export function hasProtocolFeature(
  protocols: ProtocolMap | undefined,
  id: ProtocolId,
  feature: string,
): boolean {
  const desc = protocols?.[id];
  return Boolean(desc && desc.features.includes(feature));
}

export function buildCapabilities(
  profileOrPartial?: SuiteProfileName | Partial<CapabilitiesObject>,
): CapabilitiesObject {
  if (profileOrPartial === undefined) {
    return cloneCapabilities(AEP_FULL_PROFILE.capabilities);
  }
  if (typeof profileOrPartial === "string") {
    const def = isSuiteProfileName(profileOrPartial)
      ? AEP_SUITE_PROFILES[profileOrPartial]
      : AEP_FULL_PROFILE;
    return cloneCapabilities(def.capabilities);
  }

  const baseProfile = isSuiteProfileName(profileOrPartial.profile)
    ? AEP_SUITE_PROFILES[profileOrPartial.profile]
    : AEP_FULL_PROFILE;
  const base = cloneCapabilities(baseProfile.capabilities);

  return {
    ...base,
    ...profileOrPartial,
    nodeKinds: profileOrPartial.nodeKinds ? [...profileOrPartial.nodeKinds] : base.nodeKinds,
    queries: {
      ...base.queries,
      ...profileOrPartial.queries,
    },
    sessions:
      base.sessions || profileOrPartial.sessions
        ? {
            ...base.sessions,
            ...profileOrPartial.sessions,
          }
        : undefined,
    resumption:
      base.resumption || profileOrPartial.resumption
        ? {
            enabled:
              profileOrPartial.resumption?.enabled ?? base.resumption?.enabled ?? false,
            ...(profileOrPartial.resumption?.replayWindowEvents !== undefined
              ? { replayWindowEvents: profileOrPartial.resumption.replayWindowEvents }
              : base.resumption?.replayWindowEvents !== undefined
                ? { replayWindowEvents: base.resumption.replayWindowEvents }
                : {}),
            ...(profileOrPartial.resumption?.sessionTtlMs !== undefined
              ? { sessionTtlMs: profileOrPartial.resumption.sessionTtlMs }
              : base.resumption?.sessionTtlMs !== undefined
                ? { sessionTtlMs: base.resumption.sessionTtlMs }
                : {}),
          }
        : undefined,
    dataPlane:
      base.dataPlane || profileOrPartial.dataPlane
        ? {
            ...base.dataPlane,
            ...profileOrPartial.dataPlane,
          }
        : undefined,
    rendering:
      base.rendering || profileOrPartial.rendering
        ? {
            ...base.rendering,
            ...profileOrPartial.rendering,
            ...(profileOrPartial.rendering?.fidelities
              ? { fidelities: [...profileOrPartial.rendering.fidelities] }
              : base.rendering?.fidelities
                ? { fidelities: [...base.rendering.fidelities] }
                : {}),
            ...(profileOrPartial.rendering?.formats
              ? { formats: [...profileOrPartial.rendering.formats] }
              : base.rendering?.formats
                ? { formats: [...base.rendering.formats] }
                : {}),
          }
        : undefined,
    security: {
      ...base.security,
      ...profileOrPartial.security,
      ...(profileOrPartial.security?.supportedModes
        ? { supportedModes: [...profileOrPartial.security.supportedModes] }
        : base.security.supportedModes
          ? { supportedModes: [...base.security.supportedModes] }
          : {}),
    },
    ...(profileOrPartial.vocabularies !== undefined
      ? { vocabularies: [...profileOrPartial.vocabularies] }
      : base.vocabularies !== undefined
        ? { vocabularies: [...base.vocabularies] }
        : {}),
  };
}

function intersectList<T extends string>(serverList: readonly T[], clientList?: readonly T[]): T[] {
  if (!clientList) {
    return [...serverList];
  }
  const clientSet = new Set(clientList);
  return serverList.filter((item) => clientSet.has(item));
}

export function negotiateCapabilities(
  server: CapabilitiesObject,
  client?: Partial<CapabilitiesObject>,
): CapabilitiesObject {
  const clientBase = isSuiteProfileName(client?.profile)
    ? AEP_SUITE_PROFILES[client.profile].capabilities
    : undefined;

  const clientNodeKinds = client?.nodeKinds ?? clientBase?.nodeKinds;
  const clientQueries = client?.queries ?? clientBase?.queries;
  const clientDataPlane = client?.dataPlane ?? clientBase?.dataPlane;
  const clientSessions = client?.sessions ?? clientBase?.sessions;
  const clientResumption = client?.resumption ?? clientBase?.resumption;
  const clientRendering = client?.rendering ?? clientBase?.rendering;
  const clientVocabularies = client?.vocabularies ?? clientBase?.vocabularies;

  const nodeKinds: NodeKind[] = intersectList(server.nodeKinds, clientNodeKinds);

  const queries = {
    treeQuery: (server.queries?.treeQuery ?? true) && (clientQueries?.treeQuery ?? true),
    loadChildren: (server.queries?.loadChildren ?? true) && (clientQueries?.loadChildren ?? true),
    typeWildcards:
      (server.queries?.typeWildcards ?? true) && (clientQueries?.typeWildcards ?? true),
    localityFilter:
      (server.queries?.localityFilter ?? true) && (clientQueries?.localityFilter ?? true),
  };

  const dataPlane =
    server.dataPlane || clientDataPlane
      ? {
          binaryReferences:
            (server.dataPlane?.binaryReferences ?? false) &&
            (clientDataPlane?.binaryReferences ?? true),
          streamReferences:
            (server.dataPlane?.streamReferences ?? false) &&
            (clientDataPlane?.streamReferences ?? true),
          seek: (server.dataPlane?.seek ?? false) && (clientDataPlane?.seek ?? true),
          sample: (server.dataPlane?.sample ?? false) && (clientDataPlane?.sample ?? true),
        }
      : undefined;

  const sessions =
    server.sessions || clientSessions
      ? {
          policy: server.sessions?.policy ?? "single-controller",
          allowObserverStreams:
            (server.sessions?.allowObserverStreams ?? true) &&
            (clientSessions?.allowObserverStreams ?? true),
          ...(server.sessions?.leases !== undefined || clientSessions?.leases !== undefined
            ? {
                leases:
                  (server.sessions?.leases ?? false) && (clientSessions?.leases ?? true),
              }
            : {}),
          ...(server.sessions?.optimisticConcurrency !== undefined ||
          clientSessions?.optimisticConcurrency !== undefined
            ? {
                optimisticConcurrency:
                  (server.sessions?.optimisticConcurrency ?? false) &&
                  (clientSessions?.optimisticConcurrency ?? true),
              }
            : {}),
        }
      : undefined;

  const resumption = server.resumption
    ? {
        enabled: server.resumption.enabled && (clientResumption?.enabled ?? true),
        ...(server.resumption.replayWindowEvents !== undefined
          ? { replayWindowEvents: server.resumption.replayWindowEvents }
          : {}),
        ...(server.resumption.sessionTtlMs !== undefined
          ? { sessionTtlMs: server.resumption.sessionTtlMs }
          : {}),
      }
    : undefined;

  const rendering = server.rendering
    ? {
        ...(server.rendering.fidelities
          ? {
              fidelities: intersectList<RenderFidelity>(
                server.rendering.fidelities,
                clientRendering?.fidelities,
              ),
            }
          : {}),
        ...(server.rendering.formats
          ? { formats: intersectList(server.rendering.formats, clientRendering?.formats) }
          : {}),
        ...(server.rendering.pathAnnotations !== undefined
          ? {
              pathAnnotations:
                server.rendering.pathAnnotations &&
                (clientRendering?.pathAnnotations ?? true),
            }
          : {}),
      }
    : undefined;

  let vocabularies: string[] | undefined;
  if (server.vocabularies && clientVocabularies) {
    vocabularies = intersectList(server.vocabularies, clientVocabularies);
  } else if (server.vocabularies) {
    vocabularies = [...server.vocabularies];
  }

  let profile = server.profile;
  if (client?.profile && server.profile && client.profile !== server.profile) {
    profile = undefined;
  }

  return {
    ...(profile !== undefined ? { profile } : {}),
    nodeKinds,
    queries,
    ...(sessions !== undefined ? { sessions } : {}),
    ...(resumption !== undefined ? { resumption } : {}),
    ...(dataPlane !== undefined ? { dataPlane } : {}),
    ...(rendering !== undefined ? { rendering } : {}),
    security: {
      ...server.security,
      ...(server.security.supportedModes
        ? { supportedModes: [...server.security.supportedModes] }
        : {}),
    },
    ...(vocabularies !== undefined ? { vocabularies } : {}),
  };
}
