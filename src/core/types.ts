import type { AepErrorObject } from "./errors.js";

export const AEP_PROTOCOL_VERSION = "0.2.0-beta.0";
export const AEP_SUPPORTED_PROTOCOL_VERSIONS = [AEP_PROTOCOL_VERSION] as const;
export const AEP_WEBSOCKET_SUBPROTOCOL = "aep.v1";

export interface UnsupportedVersionErrorData {
  supportedVersions: string[];
  requestedVersions?: string[];
  expectedVersion?: string;
  actualVersion?: string;
  [key: string]: AepValue | string[] | undefined;
}

export const HEAD_KEYS = {
  PROTOCOL_VERSION: "aep.protocolVersion",
  TREE_TYPE: "aep.treeType",
  SERVER_INFO: "aep.serverInfo",
  PROTOCOLS: "aep.protocols",
  CAPABILITIES: "aep.capabilities",
  PRIOR_NODES: "aep.priorNodes",
  PROFILES: "aep.profiles",
  VOCABULARIES: "aep.vocabularies",
  SESSION: "aep.session",
  SECURITY: "aep.security",
  CLOCK: "aep.clock",
  ORIGIN_ID: "aep.originId",
  MOUNT_ORIGINS: "aep.mountOrigins",
} as const;

export const META_KEYS = {
  MOUNT: "aep.mount",
  ORIGIN: "aep.origin",
  SCRIPTED: "aep.scripted",
  SCRIPT_ENGINE: "aep.scriptEngine",
} as const;

export const PROPERTY_KEYS = {
  TITLE: "title",
  LABEL: "label",
  DESCRIPTION: "description",
  ALT_TEXT: "altText",
  TREE_TYPE: "treeType",
  PROTOCOLS: "protocols",
  ENGINE: "engine",
  LAYOUT: "layout",
  APPEARANCE: "appearance",
  BOUNDS: "bounds",
  CAPTURE: "capture",
  VERSION: "version",
  RATE_LIMIT: "rateLimit",
  ELEVATION: "elevation",
  DISABLED: "disabled",
  READONLY: "readonly",
  REQUIRED: "required",
  PLACEHOLDER: "placeholder",
  MEDIA_TYPE: "mediaType",
  TEMPORAL_MODE: "temporalMode",
  VALUE_SCHEMA: "valueSchema",
  EDITABLE: "editable",
  MODAL: "modal",
  ORIENTATION: "orientation",
  ROWS: "rows",
  COLUMNS: "columns",
  LABELS: "labels",
  LEVEL: "level",
} as const;

export const STATE_KEYS = {
  VALUE: "value",
  BINARY_REF: "binaryRef",
  CHANNEL_REF: "channelRef",
  VIEW: "view",
  FOCUSED: "focused",
  PRESSED: "pressed",
  VALID: "valid",
  VALIDATION_MESSAGE: "validationMessage",
  DIRTY: "dirty",
  EXPANDED: "expanded",
  SELECTED: "selected",
  WINDOW_STATE: "windowState",
  OPEN: "open",
  PLAYBACK_STATE: "playbackState",
  POSITION_MS: "positionMs",
  SELECTION: "selection",
  STATUS: "status",
} as const;

export const CORE_OU_TYPES = [
  "env/host",
  "env/os",
  "env/app",
  "env/process",
  "env/service",
  "env/workspace",
  "env/mount",
  "term/mux",
  "robotics/body",
  "robotics/head",
  "robotics/limb",
] as const;
export type CoreOuType = (typeof CORE_OU_TYPES)[number];

export const CORE_INTERFACE_TYPES = [
  "ui/display",
  "ui/window",
  "ui/dialog",
  "ui/page",
  "ui/tray",
  "ui/hud",
  "ui/iframe",
  "term/session",
] as const;
export type CoreInterfaceType = (typeof CORE_INTERFACE_TYPES)[number];

export const CORE_API_TYPES = [
  "api/service",
  "api/rest",
  "api/rpc",
  "api/graphql",
  "api/webhook",
  "api/toolset",
  "api/launcher",
  "api/event-bus",
] as const;
export type CoreApiType = (typeof CORE_API_TYPES)[number];

export const CORE_ENDPOINT_TYPES = [
  "api/resource",
  "api/collection",
  "api/operation",
  "api/stream",
  "api/webhook-endpoint",
] as const;
export type CoreEndpointType = (typeof CORE_ENDPOINT_TYPES)[number];

export const CORE_DATABASE_TYPES = [
  "db/relational",
  "db/document",
  "db/keyval",
] as const;
export type CoreDatabaseType = (typeof CORE_DATABASE_TYPES)[number];

export const CORE_DATA_TYPES = [
  "data/table",
  "data/column",
  "data/row",
  "data/cell",
  "data/collection",
  "data/map",
  "data/form",
  "data/record",
  "data/document",
  "data/keyval",
  "data/field",
  "db/schema",
  "db/table-def",
  "db/collection-def",
  "db/column-def",
  "db/index-def",
  "db/keyspace-def",
  "db/query",
  "db/results",
  "term/history",
  "term/command",
] as const;
export type CoreDataType = (typeof CORE_DATA_TYPES)[number];

export const CORE_OBJECT_TYPES = [
  "storage/volume",
  "storage/bucket",
  "storage/directory",
  "storage/prefix",
  "object/file",
  "object/blob",
  "object/archive",
  "object/document",
  "object/image",
  "object/video",
  "object/audio",
  "substructure/heading",
  "substructure/section",
  "substructure/page",
  "substructure/frame",
  "substructure/segment",
  "substructure/track",
  "substructure/layer",
  "substructure/region",
] as const;
export type CoreObjectType = (typeof CORE_OBJECT_TYPES)[number];

export const CORE_STRUCTURE_TYPES = [
  "layout/stack",
  "layout/grid",
  "layout/split",
  "layout/section",
  "layout/panel",
  "layout/toolbar",
  "layout/tab-bar",
  "layout/tab",
  "doc/heading",
  "doc/paragraph",
  "doc/list",
  "doc/list-item",
  "doc/blockquote",
  "doc/code-block",
] as const;
export type CoreStructureType = (typeof CORE_STRUCTURE_TYPES)[number];

export const CORE_COMPONENT_TYPES = [
  "media/video-player",
  "media/audio-player",
  "ui/code-editor",
  "ui/file-tree",
  "robotics/arm-module",
  "robotics/sensor-pod",
] as const;
export type CoreComponentType = (typeof CORE_COMPONENT_TYPES)[number];

export const CORE_DOCUMENT_TYPES = [
  "doc/rich-text",
  "doc/markdown",
  "doc/page-doc",
] as const;
export type CoreDocumentType = (typeof CORE_DOCUMENT_TYPES)[number];

export const CORE_VIEW_TYPES = [
  "view/text",
  "view/span",
  "view/label",
  "view/badge",
  "view/code",
  "view/image",
  "view/icon",
  "view/video-surface",
  "view/audio-output",
  "view/canvas",
  "view/progress",
  "term/screen",
] as const;
export type CoreViewType = (typeof CORE_VIEW_TYPES)[number];

export const CORE_EDITABLE_TYPES = [
  "input/text",
  "input/textarea",
  "input/number",
  "input/password",
  "input/search",
  "input/checkbox",
  "input/switch",
  "input/toggle",
  "input/radio-group",
  "input/radio",
  "input/select",
  "input/combobox",
  "input/slider",
  "input/range-slider",
  "input/date",
  "input/color",
  "input/voice",
] as const;
export type CoreEditableType = (typeof CORE_EDITABLE_TYPES)[number];

export const CORE_CONTROL_TYPES = [
  "control/button",
  "control/icon-button",
  "control/menu-item",
  "control/link",
  "control/command",
  "control/toolbar-button",
] as const;
export type CoreControlType = (typeof CORE_CONTROL_TYPES)[number];

export const CORE_CHANNEL_TYPES = [
  "media/video",
  "media/audio",
  "graphics/canvas-ops",
  "term/pty",
  "sensor/camera",
  "sensor/depth",
  "sensor/lidar",
  "sensor/mic",
  "sensor/imu",
  "actuator/speaker",
  "actuator/joint",
  "actuator/gripper",
  "event/stream",
] as const;
export type CoreChannelType = (typeof CORE_CHANNEL_TYPES)[number];

export const CORE_TREE_TYPES = [
  "env/composite",
  "env/desktop",
  "env/browser",
  "env/robotics",
  "env/cloud",
  "storage/filesystem",
  "storage/prefix-tree",
  "db/relational",
  "db/document",
  "db/keyval",
  "api/service",
  "hooks/downstream",
] as const;
export type CoreTreeType = (typeof CORE_TREE_TYPES)[number];

export const CORE_BUILTIN_TYPES = {
  ou: CORE_OU_TYPES,
  interface: CORE_INTERFACE_TYPES,
  api: CORE_API_TYPES,
  endpoint: CORE_ENDPOINT_TYPES,
  database: CORE_DATABASE_TYPES,
  data: CORE_DATA_TYPES,
  object: CORE_OBJECT_TYPES,
  structure: CORE_STRUCTURE_TYPES,
  component: CORE_COMPONENT_TYPES,
  document: CORE_DOCUMENT_TYPES,
  view: CORE_VIEW_TYPES,
  editable: CORE_EDITABLE_TYPES,
  control: CORE_CONTROL_TYPES,
  channel: CORE_CHANNEL_TYPES,
} as const;

export const STANDARD_METHODS = [
  "read",
  "write",
  "edit",
  "create",
  "list",
  "query",
  "filter",
  "sort",
  "remove",
  "removeMany",
  "copy",
  "move",
  "invoke",
] as const;
export type StandardMethodName = (typeof STANDARD_METHODS)[number];

export type AepPrimitive = null | boolean | number | string;
export type AepValue = AepPrimitive | AepValue[] | { [key: string]: AepValue };
export type MetaMap = Record<string, AepValue>;
export type PropertyMap = Record<string, AepValue>;
export type SchemaObject = Record<string, AepValue>;
export type Path = string;
export type MimeTypeTag = string;
export type TypeTag = MimeTypeTag;
export type TreeType = MimeTypeTag;
export type TypePattern = string;

export type NodeKind =
  | "ou"
  | "interface"
  | "api"
  | "endpoint"
  | "database"
  | "data"
  | "object"
  | "structure"
  | "component"
  | "document"
  | "view"
  | "editable"
  | "control"
  | "channel";

export type Locality = "physical" | "logical";
export type Direction = "sense" | "act" | "duplex";
export type DeliveryMode = "stream" | "stream+seek";
export type PayloadMode = "binary" | "event";
export type RenderFidelity = "minimal" | "express" | "full";
export type AuthMode =
  | "unauthenticated"
  | "mtls"
  | "os-peer"
  | "bearer"
  | "api-key"
  | "challenge-response";
export type ElevationLevel = "none" | "confirm" | "elevated" | "admin";
export type AllowedFactor =
  | "human-approval"
  | "totp"
  | "passkey"
  | "token"
  | "policy-attestation"
  | "external-hook";
export type LeaseMode = "exclusive-write" | "shared-read";
export type ServiceStatus = "healthy" | "degraded" | "unavailable" | "rate-limited";
export type TemporalState = "static" | "dynamic";
export type Orientation = "horizontal" | "vertical";
export type WindowState = "normal" | "minimized" | "maximized" | "fullscreen";
export type PlaybackState = "idle" | "playing" | "paused" | "buffering" | "ended" | "error";
export type InvocationMode = "request-response" | "notification";
export type SideEffect = "none" | "read" | "write";
export type SeekUnit = "ms" | "seconds" | "frames" | "bytes" | "samples" | "events";
export type SessionRole = "controller" | "observer";
export type SessionPolicy = "single-controller" | "multi-controller" | "isolated";

export type ProtocolId =
  | "aep-core"
  | "aep-mesh"
  | "aep-stream"
  | "aep-ui"
  | "aep-render"
  | "aep-terminal"
  | "aep-storage"
  | "aep-db"
  | "aep-script"
  | "aep-identity"
  | "aep-access";

export type SuiteProfileName =
  | "aep-minimal"
  | "aep-headless"
  | "aep-interactive"
  | "aep-browser"
  | "aep-full";

export interface ProtocolDescriptor {
  version: string;
  features: string[];
}

export type ProtocolMap = Partial<Record<ProtocolId, ProtocolDescriptor>> &
  Record<string, ProtocolDescriptor | undefined>;

export type FilterOp =
  | "eq"
  | "ne"
  | "lt"
  | "lte"
  | "gt"
  | "gte"
  | "in"
  | "contains"
  | "startsWith"
  | "exists"
  | "regex"
  | "and"
  | "or"
  | "not";

export interface FilterExpr {
  op: FilterOp;
  field?: string;
  value?: AepValue;
  filters?: FilterExpr[];
  [key: string]: AepValue | FilterExpr[] | undefined;
}

export type SortDir = "asc" | "desc";

export interface SortSpec {
  field: string;
  dir: SortDir;
}

export interface ViewState {
  isPartial: boolean;
  filter?: FilterExpr;
  sort?: SortSpec[];
  projection?: string[];
  offset?: number;
  limit?: number;
  cursor?: string;
  materializedCount: number;
  totalCount?: number;
  [key: string]: AepValue | FilterExpr | SortSpec[] | string[] | undefined;
}

export interface PriorNode {
  hopId: string;
  providerId?: string;
  sessionId?: string;
  anchorPath?: Path;
  principalId?: string;
}

export type RouteKind = "upstream" | "downstream" | "sibling" | "self";

export interface RouteTarget {
  target: RouteKind;
  hopId?: string;
  siblingId?: string;
}

export interface LayoutPadding {
  top?: number;
  right?: number;
  bottom?: number;
  left?: number;
}

export interface LayoutSpec {
  flow?: "vertical" | "horizontal" | "grid" | "split" | "wrap";
  gap?: number;
  padding?: number | LayoutPadding;
  width?: number | "fill" | "hug";
  height?: number | "fill" | "hug";
  minWidth?: number;
  maxWidth?: number;
  minHeight?: number;
  maxHeight?: number;
  flex?: number;
  align?: "start" | "center" | "end" | "stretch" | "space-between";
  justify?: "start" | "center" | "end" | "stretch" | "space-between";
  scroll?: "none" | "vertical" | "horizontal" | "both";
}

export interface AppearanceSpec {
  variant?: "default" | "primary" | "secondary" | "muted" | "success" | "warning" | "danger";
  emphasis?: "subtle" | "normal" | "strong";
  density?: "compact" | "comfortable";
  monospace?: boolean;
  border?: boolean;
}

export interface ElevationSpec {
  level: ElevationLevel;
  scopes?: string[];
  allowedFactors?: AllowedFactor[];
  requireReason?: boolean;
  [key: string]: AepValue | undefined;
}

export interface PrincipalDescriptor {
  id: string;
  kind: string;
  displayName?: string;
  keyId?: string;
  delegatorId?: string;
  scopes?: string[];
  claims?: Record<string, AepValue>;
  effectiveCaveats?: Record<string, AepValue>;
  [key: string]: AepValue | undefined;
}

export interface AuthChallenge {
  challengeId: string;
  algorithm: string;
  nonce: string;
  channelBinding?: string;
  expiresAt: string;
  [key: string]: AepValue | undefined;
}

export interface ElevationChallengeData {
  challengeId: string;
  targetPath: Path;
  operation: string;
  level: ElevationLevel;
  requiredScopes: string[];
  allowedFactors: AllowedFactor[];
  instructions: string;
  expiresAt: string;
  approvalEndpointPath?: Path;
  [key: string]: AepValue | undefined;
}

export interface ElevationGrantSummary {
  grantId: string;
  level: ElevationLevel;
  targetPath?: Path;
  scopes: string[];
  singleUse: boolean;
  expiresAt?: string;
}

export interface ElevationAuditRecord {
  timestamp: string;
  sessionId: string;
  principalId?: string;
  priorNodes?: PriorNode[];
  grantId?: string;
  challengeId?: string;
  approvalId?: string;
  targetPath?: Path;
  operation: string;
  level: ElevationLevel;
  scopes: string[];
  factorType?: AllowedFactor;
  reason?: string;
  outcome: "granted" | "pending" | "denied" | "executed" | "expired" | "revoked" | "dropped";
}

export interface ChannelEvent {
  name?: string;
  id?: string;
  payload: AepValue;
  headers?: Record<string, AepValue>;
}

export interface SeekSpec {
  seekable: boolean;
  unit?: SeekUnit;
  durationMs?: number;
  startOffset?: number;
  endOffset?: number;
}

export interface BinaryRef {
  refId: string;
  mediaType: string;
  sizeBytes?: number;
  meta?: MetaMap;
}

export interface StreamRef {
  refId: string;
  mediaType: string;
  frameRate?: number;
  sampleRate?: number;
  channelCount?: number;
  seek?: SeekSpec;
  meta?: MetaMap;
}

export interface Region {
  x: number;
  y: number;
  width: number;
  height: number;
  coordSpace?: "pixel" | "normalized" | string;
}

export type CropRegion = Region;

export interface ResizeSpec {
  width?: number;
  height?: number;
  scale?: number;
  fit?: "contain" | "cover" | "stretch";
}

export interface RenderSettings {
  fidelity?: RenderFidelity;
  format?: MimeTypeTag;
  quality?: number;
  crop?: CropRegion;
  resize?: ResizeSpec;
  maxDepth?: number;
  annotatePaths?: boolean;
  [key: string]: unknown;
}

export interface MethodDecl {
  name: string;
  description?: string;
  inputSchema?: SchemaObject;
  outputSchema?: SchemaObject;
  mode?: InvocationMode;
  sideEffects: SideEffect;
  elevation?: ElevationSpec;
  meta?: MetaMap;
}

export interface EventDecl {
  name: string;
  description?: string;
  payloadSchema?: SchemaObject;
  meta?: MetaMap;
}

export interface CaptureDescriptor {
  binary: boolean;
  mediaType?: string;
  refId?: string;
  regionSupported?: boolean;
  fidelities?: RenderFidelity[];
  [key: string]: AepValue | undefined;
}

export interface SelectionState {
  start: number;
  end: number;
  anchorPath?: Path;
  focusPath?: Path;
  [key: string]: AepValue | undefined;
}

export interface NodeState {
  value?: AepValue;
  binaryRef?: BinaryRef;
  channelRef?: Path;
  view?: ViewState;
  focused?: boolean;
  pressed?: boolean;
  valid?: boolean;
  validationMessage?: string;
  dirty?: boolean;
  expanded?: boolean;
  selected?: boolean;
  windowState?: WindowState;
  open?: boolean;
  playbackState?: PlaybackState;
  positionMs?: number;
  selection?: SelectionState;
  status?: ServiceStatus | string;
  [key: string]: AepValue | BinaryRef | SelectionState | ViewState | undefined;
}

export interface NodeHeader {
  id: string;
  uid?: string;
  kind: NodeKind;
  type?: TypeTag;
  locality?: Locality;
  revision?: number;
  properties?: PropertyMap;
  state?: NodeState;
  methods?: MethodDecl[];
  events?: EventDecl[];
  meta?: MetaMap;
  hasChildren?: boolean;
}

export type OUChild =
  | OUNode
  | InterfaceNode
  | ApiNode
  | DatabaseNode
  | DataContainerNode
  | ObjectNode
  | ChannelNode;

export interface OUNode extends NodeHeader {
  kind: "ou";
  children?: OUChild[];
}

export type InterfaceChild =
  | ElementNode
  | DataContainerNode
  | ObjectNode
  | InterfaceNode
  | ChannelNode;

export interface InterfaceNode extends NodeHeader {
  kind: "interface";
  children?: InterfaceChild[];
}

export type ApiChild = EndpointNode | ApiNode | DataContainerNode | ObjectNode | ChannelNode;

export interface ApiNode extends NodeHeader {
  kind: "api";
  children?: ApiChild[];
}

export type EndpointChild = EndpointNode | DataContainerNode | ObjectNode | ChannelNode;

export interface EndpointNode extends NodeHeader {
  kind: "endpoint";
  children?: EndpointChild[];
}

export type DatabaseChild = DatabaseNode | DataContainerNode | ObjectNode | ChannelNode;

export interface DatabaseNode extends NodeHeader {
  kind: "database";
  children?: DatabaseChild[];
}

export type DataChild =
  | DataContainerNode
  | ElementNode
  | ObjectNode
  | InterfaceNode
  | ChannelNode;

export interface DataContainerNode extends NodeHeader {
  kind: "data";
  children?: DataChild[];
}

export type ObjectChild =
  | ObjectNode
  | DataContainerNode
  | StructureElementNode
  | ViewElementNode
  | ChannelNode;

export interface ObjectNode extends NodeHeader {
  kind: "object";
  children?: ObjectChild[];
}

export type StructureChild = ElementNode | DataContainerNode | ObjectNode | InterfaceNode;

export interface StructureElementNode extends NodeHeader {
  kind: "structure";
  children?: StructureChild[];
}

export type ComponentChild =
  | ElementNode
  | DataContainerNode
  | ObjectNode
  | InterfaceNode
  | ChannelNode;

export interface ComponentElementNode extends NodeHeader {
  kind: "component";
  children?: ComponentChild[];
}

export type DocumentChild = ElementNode | DataContainerNode | ObjectNode | InterfaceNode;

export interface DocumentElementNode extends NodeHeader {
  kind: "document";
  children?: DocumentChild[];
}

export interface ViewElementNode extends NodeHeader {
  kind: "view";
  children?: ElementNode[];
}

export interface EditableElementNode extends NodeHeader {
  kind: "editable";
  children?: ElementNode[];
}

export interface ControlElementNode extends NodeHeader {
  kind: "control";
  children?: ElementNode[];
}

export type ElementNode =
  | StructureElementNode
  | ComponentElementNode
  | DocumentElementNode
  | ViewElementNode
  | EditableElementNode
  | ControlElementNode;

export interface ChannelNode extends NodeHeader {
  kind: "channel";
  mediaType: MimeTypeTag;
  direction: Direction;
  deliveryMode: DeliveryMode;
  payloadMode?: PayloadMode;
  eventSchema?: SchemaObject;
  streamRef?: StreamRef;
}

export type BodyChild =
  | OUNode
  | InterfaceNode
  | ApiNode
  | DatabaseNode
  | DataContainerNode
  | ObjectNode
  | ChannelNode;

export type AepNode =
  | OUNode
  | InterfaceNode
  | ApiNode
  | EndpointNode
  | DatabaseNode
  | DataContainerNode
  | ObjectNode
  | StructureElementNode
  | ComponentElementNode
  | DocumentElementNode
  | ViewElementNode
  | EditableElementNode
  | ControlElementNode
  | ChannelNode;

export interface BodyRoot {
  path: "/";
  kind: "body";
  children: BodyChild[];
}

export type NodeOrBodyRoot = BodyRoot | AepNode;

export interface Root {
  head: MetaMap;
  body: BodyChild[];
}

export interface CapabilitiesObject {
  profile?: string;
  nodeKinds: NodeKind[];
  queries?: {
    treeQuery?: boolean;
    loadChildren?: boolean;
    typeWildcards?: boolean;
    localityFilter?: boolean;
  };
  sessions?: {
    policy?: SessionPolicy;
    allowObserverStreams?: boolean;
    leases?: boolean;
    optimisticConcurrency?: boolean;
  };
  resumption?: {
    enabled: boolean;
    replayWindowEvents?: number;
    sessionTtlMs?: number;
  };
  dataPlane?: {
    binaryReferences?: boolean;
    streamReferences?: boolean;
    seek?: boolean;
    sample?: boolean;
  };
  rendering?: {
    fidelities?: RenderFidelity[];
    formats?: string[];
    pathAnnotations?: boolean;
  };
  security: {
    mode: string;
    supportedModes?: string[];
    elevation?: boolean;
    authorizationHook?: "none" | "local-static" | "external" | "aep-access";
    approvalHook?: boolean;
    reserved?: boolean;
  };
  vocabularies?: string[];
}

export interface ServerInfo {
  name: string;
  version: string;
  description?: string;
}

export interface ClientInfo {
  name: string;
  version: string;
}

export interface SessionDescriptor {
  sessionId: string;
  role: SessionRole;
  policy: SessionPolicy;
  resumeToken?: string;
}

export interface SecurityDescriptor {
  mode: AuthMode | string;
  token?: string;
  apiKey?: string;
  keyId?: string;
  principal?: PrincipalDescriptor;
  sessionAuthenticated?: boolean;
  expiresAt?: string;
  elevation?: {
    activeGrants?: ElevationGrantSummary[];
  };
  reserved?: boolean;
  [key: string]:
    | AepValue
    | PrincipalDescriptor
    | { activeGrants?: ElevationGrantSummary[] }
    | undefined;
}

export interface RequestEnvelope {
  protocolVersion: string;
  kind: "request";
  id: string;
  method: string;
  params?: unknown;
  route?: RouteTarget;
}

export interface SuccessResponseEnvelope {
  protocolVersion: string;
  kind: "response";
  id: string;
  ok: true;
  result: unknown;
}

export interface ErrorResponseEnvelope {
  protocolVersion: string;
  kind: "response";
  id: string;
  ok: false;
  error: AepErrorObject;
}

export interface NotificationEnvelope {
  protocolVersion: string;
  kind: "notification";
  method: string;
  params?: unknown;
  seq?: number;
  route?: RouteTarget;
}

export type ControlEnvelope =
  | RequestEnvelope
  | SuccessResponseEnvelope
  | ErrorResponseEnvelope
  | NotificationEnvelope;

export interface DownstreamExportConfig {
  enabled: boolean;
  treeType?: TreeType;
  protocols?: ProtocolMap;
}

export interface SessionInitializeParams {
  clientInfo: ClientInfo;
  supportedVersions: string[];
  protocols?: ProtocolMap;
  capabilities?: Partial<CapabilitiesObject>;
  priorNodes?: PriorNode[];
  downstreamExport?: DownstreamExportConfig;
  security?: SecurityDescriptor;
  session?: {
    role?: SessionRole;
    allowDowngradeToObserver?: boolean;
  };
}

export interface SessionInitializeResult {
  protocolVersion: string;
  serverInfo: ServerInfo;
  protocols: ProtocolMap;
  authRequired?: boolean;
  challenge?: AuthChallenge;
  head?: MetaMap;
  session?: SessionDescriptor;
  security: SecurityDescriptor;
}

export interface SessionAuthenticateParams {
  mode: AuthMode | string;
  challengeId?: string;
  signature?: string;
  token?: string;
  apiKey?: string;
}

export interface SessionAuthenticateResult {
  authenticated: true;
  head?: MetaMap;
  session?: SessionDescriptor;
  security: SecurityDescriptor;
}

export interface SessionResumeParams {
  sessionId: string;
  resumeToken: string;
  lastControlSeq?: number;
  subscriptions?: Array<{
    subscriptionId: string;
    lastSequence?: number;
  }>;
}

export interface ResumedSubscriptionStatus {
  subscriptionId: string;
  status: "resumed" | "resync_required" | "closed";
}

export interface SessionResumeResult {
  resumed: true;
  sessionId: string;
  resumeToken: string;
  currentControlSeq: number;
  replayedCount: number;
  resyncRequired?: boolean;
  head?: MetaMap;
  subscriptions: ResumedSubscriptionStatus[];
}

export interface SessionAcquireLeaseParams {
  path: Path;
  uid?: string;
  leaseId?: string;
  mode?: LeaseMode;
  durationMs?: number;
  holderName?: string;
}

export interface SessionAcquireLeaseResult {
  leaseId: string;
  path: Path;
  uid?: string;
  mode: LeaseMode;
  expiresAt: string;
}

export interface SessionReleaseLeaseParams {
  leaseId: string;
}

export interface SessionReleaseLeaseResult {
  released: true;
  leaseId: string;
}

export interface SessionElevateParams {
  challengeId?: string;
  targetPath?: Path;
  scopes?: string[];
  level: ElevationLevel;
  reason: string;
  durationMs?: number;
  singleUse?: boolean;
  factor: {
    type: AllowedFactor;
    proof?: string | Record<string, AepValue>;
    waitForApproval?: boolean;
  };
}

export interface SessionElevateResult {
  grantId: string;
  status: "granted" | "pending" | "denied";
  level: ElevationLevel;
  targetPath?: Path;
  scopes: string[];
  singleUse: boolean;
  expiresAt?: string;
}

export interface SessionDropElevationParams {
  grantId?: string;
}

export interface SessionDropElevationResult {
  dropped: string[];
}

export interface SessionCloseParams {
  reason?: string;
}

export interface SessionCloseResult {
  closed: true;
}

export interface TreeGetParams {
  path?: Path;
  maxDepth?: number;
  includeHead?: boolean;
}

export interface TreeGetResult {
  head?: MetaMap;
  node: NodeOrBodyRoot;
}

export interface TreeQueryKeyValueFilter {
  key: string;
  value?: AepValue;
}

export type TreeQueryMetaFilter = TreeQueryKeyValueFilter;

export interface TreeQueryParams {
  rootPath?: Path;
  uids?: string[];
  kinds?: NodeKind[];
  types?: TypePattern[];
  locality?: Locality;
  hasProtocol?: ProtocolId;
  properties?: TreeQueryKeyValueFilter[];
  state?: TreeQueryKeyValueFilter[];
  meta?: TreeQueryKeyValueFilter[];
  hasMethod?: string;
  direction?: Direction;
  payloadMode?: PayloadMode;
  mediaTypePrefix?: string;
  textContains?: string;
  maxDepth?: number;
  cursor?: string;
  limit?: number;
}

export interface TreeQueryMatch {
  path: Path;
  node: AepNode;
  depth: number;
}

export interface TreeQueryResult {
  matches: TreeQueryMatch[];
  totalCount: number;
  nextCursor?: string;
}

export interface NodeGetParams {
  path?: Path;
  uid?: string;
  followMoves?: boolean;
  maxDepth?: number;
  grantId?: string;
}

export interface NodeGetResult {
  path: Path;
  resolvedPath?: Path;
  node: AepNode;
}

export interface NodeLoadChildrenParams {
  path?: Path;
  uid?: string;
  followMoves?: boolean;
  cursor?: string;
  limit?: number;
  grantId?: string;
}

export interface NodeLoadChildrenResult {
  path: Path;
  resolvedPath?: Path;
  children: AepNode[];
  hasMore?: boolean;
  nextCursor?: string;
}

export interface NodeInvokeParams {
  path?: Path;
  uid?: string;
  followMoves?: boolean;
  method: string;
  params?: unknown;
  expectedRevision?: number;
  leaseId?: string;
  grantId?: string;
}

export interface NodeInvokeResult<T = unknown> {
  path: Path;
  resolvedPath?: Path;
  method: string;
  revision?: number;
  result: T;
}

export interface ApprovalPreview {
  summary: string;
  diff?: string;
  params?: AepValue;
}

export interface ApprovalRequestParams {
  approvalId: string;
  challengeId?: string;
  principal?: PrincipalDescriptor | Record<string, AepValue>;
  priorNodes?: PriorNode[];
  targetPath: Path;
  operation: string;
  reason: string;
  riskLevel?: "low" | "medium" | "high" | "critical";
  preview?: ApprovalPreview;
  expiresAt: string;
}

export interface ApprovalResolveParams {
  approvalId: string;
  decision: "approved" | "denied";
  approver?: {
    id: string;
    kind: string;
  };
  comment?: string;
  receipt?: string;
}

export interface ApprovalResolveResult {
  approvalId: string;
  decision: "approved" | "denied";
  resolved: true;
}

export interface HeadUpdatedParams {
  head: MetaMap;
}

export interface NodeAddedParams {
  parentPath: Path;
  node: AepNode;
  index?: number;
}

export interface NodeUpdatedParams {
  path: Path;
  node: AepNode;
}

export interface NodeMovedParams {
  fromPath: Path;
  toPath: Path;
  uid?: string;
  node?: AepNode;
  index?: number;
}

export interface NodeRemovedParams {
  path: Path;
}

export interface NodeEventParams {
  path: Path;
  event: string;
  timestamp: string;
  data?: unknown;
}

export interface SessionAuthExpiringParams {
  expiresAt: string;
  remainingMs: number;
}

export interface SessionElevationUpdatedParams {
  grantId: string;
  challengeId?: string;
  status: "granted" | "denied" | "expired" | "revoked";
  expiresAt?: string;
  reason?: string;
}

export interface SessionLeaseUpdatedParams {
  leaseId: string;
  path: Path;
  uid?: string;
  status: "acquired" | "released" | "expired";
  holderSessionId: string;
  holderName?: string;
  expiresAt?: string;
}

export interface GetBinaryOptions {
  offset?: number;
  length?: number;
  format?: MimeTypeTag;
  [key: string]: unknown;
}

export interface GetBinaryParams {
  refId?: string;
  path?: Path;
  uid?: string;
  followMoves?: boolean;
  grantId?: string;
  params?: GetBinaryOptions;
}

export interface GetBinaryResult {
  reference: BinaryRef;
  data: Uint8Array;
}

export interface PutBinaryParams {
  path: Path;
  refId?: string;
  mediaType: MimeTypeTag;
  overwrite?: boolean;
  expectedRevision?: number;
  offset?: number;
  totalSizeBytes?: number;
  isFinal?: boolean;
  data: Uint8Array;
  grantId?: string;
}

export interface PutBinaryResult {
  path: Path;
  uid?: string;
  reference: BinaryRef;
  revision?: number;
  writtenBytes: number;
}

export interface DataRenderParams {
  path?: Path;
  uid?: string;
  followMoves?: boolean;
  grantId?: string;
  settings?: RenderSettings;
}

export interface DataRenderResult {
  path: Path;
  resolvedPath?: Path;
  fidelity: RenderFidelity;
  mediaType: MimeTypeTag;
  dimensions?: {
    width: number;
    height: number;
  };
  reference?: BinaryRef;
  data: Uint8Array | string;
  pathMap?: Record<string, Path>;
}

export interface RenderHitTestParams {
  path?: Path;
  x: number;
  y: number;
  coordSpace?: "pixel" | "normalized" | string;
}

export interface RenderHitTestResult {
  path: Path;
  uid?: string;
  kind: NodeKind;
  bounds: Region;
}

export interface ChannelOpenOptions {
  resolution?: { width: number; height: number };
  frameRate?: number;
  sampleRate?: number;
  bitrate?: number;
  quality?: number;
  volume?: number;
  muted?: boolean;
  crop?: CropRegion;
  encoding?: string;
  startOffset?: number;
  unit?: SeekUnit;
  eventFilter?: {
    names?: string[];
  };
  [key: string]: unknown;
}

export interface ChannelOpenParams {
  path?: Path;
  uid?: string;
  followMoves?: boolean;
  refId?: string;
  leaseId?: string;
  grantId?: string;
  params?: ChannelOpenOptions;
}

export interface ChannelOpenResult {
  subscriptionId: string;
  path?: Path;
  resolvedPath?: Path;
  reference: StreamRef;
  direction: Direction;
  payloadMode: PayloadMode;
}

export interface ChannelConfigureParams {
  subscriptionId?: string;
  path?: Path;
  uid?: string;
  params: {
    volume?: number;
    muted?: boolean;
    resolution?: { width: number; height: number };
    frameRate?: number;
    bitrate?: number;
    quality?: number;
    crop?: CropRegion | null;
    codec?: MimeTypeTag;
    eventFilter?: {
      names?: string[];
    };
  };
}

export interface ChannelConfigureResult {
  applied: Record<string, AepValue>;
  revision?: number;
}

export interface ChannelSendParams {
  subscriptionId: string;
  leaseId?: string;
  sequence?: number;
  timestamp?: string;
  mediaType?: MimeTypeTag;
  data?: Uint8Array;
  event?: ChannelEvent;
  isFinal?: boolean;
}

export interface ChannelSendResult {
  accepted: boolean;
  sequence?: number;
}

export interface ChannelSeekParams {
  subscriptionId: string;
  offset: number;
  unit?: SeekUnit;
}

export interface ChannelSeekResult {
  subscriptionId: string;
  offset: number;
  unit?: SeekUnit;
}

export interface ChannelSampleParams {
  path?: Path;
  uid?: string;
  followMoves?: boolean;
  refId?: string;
  offset: number;
  unit?: SeekUnit;
  grantId?: string;
  params?: Record<string, unknown>;
}

export interface ChannelSampleResult {
  reference: StreamRef;
  resolvedPath?: Path;
  offset: number;
  unit?: SeekUnit;
  mediaType: MimeTypeTag;
  timestamp?: string;
  data?: Uint8Array;
  event?: ChannelEvent;
}

export interface ChannelCloseParams {
  subscriptionId: string;
}

export interface ChannelCloseResult {
  closed: boolean;
  subscriptionId: string;
}

export interface ChannelChunkParams {
  subscriptionId: string;
  refId: string;
  sequence: number;
  timestamp: string;
  mediaType: MimeTypeTag;
  offset?: number;
  data?: Uint8Array;
  event?: ChannelEvent;
  isFinal?: boolean;
}

export interface ChannelClosedParams {
  subscriptionId: string;
  refId: string;
  reason?: string;
}

/* --- aep-mesh RPCs & Notifications --- */
export interface TreeMountParams {
  mountId?: string;
  mode?: "pull" | "push";
  anchorPath: Path;
  remotePath?: Path;
  connection?: Record<string, unknown> | string;
  treeType?: TreeType;
  replace?: boolean;
  lazy?: boolean;
  timeoutMs?: number;
  authPropagation?: Record<string, unknown>;
  allowElevation?: boolean;
  body?: BodyChild[];
  head?: MetaMap;
  nodeKind?: Exclude<NodeKind, "channel">;
}

export interface TreeMountResult {
  mountId: string;
  anchorPath: Path;
  status: "mounted" | "pending";
  protocols: ProtocolMap;
}

export interface TreeUnmountParams {
  mountId?: string;
  anchorPath?: Path;
  force?: boolean;
}

export interface TreeUnmountResult {
  unmounted: true;
  mountId: string;
  anchorPath: Path;
}

export interface TreeListMountsParams {
  rootPath?: Path;
}

export interface MountSummary {
  mountId: string;
  anchorPath: Path;
  remotePath: Path;
  mode: "pull" | "push";
  status: "healthy" | "degraded" | "unavailable";
  treeType?: TreeType;
  protocols?: ProtocolMap;
}

export interface TreeListMountsResult {
  mounts: MountSummary[];
}

export interface TreeSiblingsParams {
  path?: Path;
  types?: TypePattern[];
  hasProtocol?: ProtocolId;
}

export interface SiblingDescriptor {
  siblingId: string;
  anchorPath: Path;
  treeType?: TreeType;
  protocols: ProtocolMap;
  peerConnectSupported: boolean;
}

export interface TreeSiblingsResult {
  siblings: SiblingDescriptor[];
}

export interface PeerConnectParams {
  targetSiblingId: string;
  requestedProtocols: ProtocolId[];
  scopes?: string[];
  ttlMs?: number;
}

export interface PeerConnectResult {
  peerSessionId: string;
  transport: "quic" | "webrtc" | "wss";
  uri: string;
  tlsPinSha256?: string[];
  peerToken: string;
  expiresAt: string;
}

export interface MountAttachedParams {
  mountId: string;
  anchorPath: Path;
  mode: "pull" | "push";
  treeType?: TreeType;
  protocols?: ProtocolMap;
}

export interface MountDetachedParams {
  mountId: string;
  anchorPath: Path;
  reason?: string;
}

export interface MountStatusChangedParams {
  mountId: string;
  anchorPath: Path;
  status: "healthy" | "degraded" | "unavailable";
  error?: AepErrorObject;
}

/* --- aep-script RPCs --- */
export type ScriptEngine = "wasm" | "js";

export interface ScriptCapabilities {
  allowedPaths: Path[];
  allowedRoutes?: RouteKind[];
  allowedSideEffects: SideEffect[];
  allowChannels?: boolean;
  maxCalls?: number;
}

export interface ScriptLimits {
  maxMemoryBytes?: number;
  maxFuel?: number;
  timeoutMs?: number;
}

export interface ScriptExecParams {
  engine: ScriptEngine;
  code: Uint8Array | string;
  entry?: string;
  input?: AepValue;
  capabilities: ScriptCapabilities;
  limits?: ScriptLimits;
  grantId?: string;
}

export interface ScriptExecResult {
  output: AepValue;
  stats: {
    fuelUsed?: number;
    durationMs: number;
    hostCallCount: number;
  };
}

export interface ScriptDefineMethodParams {
  targetPath: Path;
  methodName: string;
  description?: string;
  inputSchema?: SchemaObject;
  outputSchema?: SchemaObject;
  sideEffects: SideEffect;
  engine: ScriptEngine;
  code: Uint8Array | string;
  capabilities: ScriptCapabilities;
  limits?: ScriptLimits;
  ttlMs?: number;
  scope?: "session" | "persistent";
}

export interface ScriptDefineMethodResult {
  targetPath: Path;
  methodName: string;
  revision?: number;
}

export interface ScriptRemoveMethodParams {
  targetPath: Path;
  methodName: string;
}

export interface ScriptRemoveMethodResult {
  removed: boolean;
}

export interface ScriptListMethodsParams {
  rootPath?: Path;
}

export interface ScriptMethodSummary {
  targetPath: Path;
  methodName: string;
  engine: ScriptEngine;
  scope: "session" | "persistent";
  expiresAt?: string;
}

export interface ScriptListMethodsResult {
  methods: ScriptMethodSummary[];
}

/* --- aep-identity RPCs & Notifications --- */
export interface CaveatSpec {
  issuerId?: string;
  subjectKey?: string;
  hopId?: string;
  allowedPaths?: Path[];
  allowedTypes?: TypePattern[];
  allowedSideEffects?: SideEffect[];
  maxElevation?: ElevationLevel;
  expiresAt?: string;
  nonce?: string;
}

export interface CaveatSummary extends CaveatSpec {
  issuerId: string;
  subjectKey: string;
  expiresAt: string;
  nonce: string;
}

export interface IdentityWhoamiResult {
  principal: PrincipalDescriptor;
  delegationChain: CaveatSummary[];
  effectiveCaveats: Record<string, AepValue>;
  channelBound: boolean;
}

export interface IdentityDelegateParams {
  subjectKey: string;
  subjectId?: string;
  caveats: CaveatSpec;
  ttlMs: number;
}

export interface IdentityDelegateResult {
  token: string;
  delegationId: string;
  expiresAt: string;
}

export interface IdentityRevokeParams {
  delegationId: string;
  reason?: string;
}

export interface IdentityRevokeResult {
  revoked: true;
  delegationId: string;
}

export interface IdentityRevokedParams {
  delegationId: string;
  revokedAt: string;
  reason?: string;
}

/* --- aep-access RPCs & Notifications --- */
export interface AccessRuleSubject {
  kind?: string;
  idPattern?: string;
}

export interface AccessRuleLineage {
  requireHops?: string[];
  forbidHops?: string[];
}

export interface ApprovalPolicySpec {
  quorum?: number;
  approverKinds?: Array<"human" | "supervisor-agent" | "external-webhook">;
  requireDiffPreview?: boolean;
  requireSignedReceipt?: boolean;
}

export interface AccessRule {
  id: string;
  priority?: number;
  subjects?: AccessRuleSubject[];
  lineage?: AccessRuleLineage;
  paths?: Path[];
  kinds?: NodeKind[];
  types?: TypePattern[];
  locality?: Locality;
  operations?: string[];
  sideEffects?: SideEffect[];
  effect: "allow" | "deny" | "elevate";
  elevation?: ElevationSpec;
  approvalPolicy?: ApprovalPolicySpec;
}

export interface AccessCheckParams {
  items: Array<{
    path: Path;
    operation: string;
    sideEffects?: SideEffect;
  }>;
}

export interface AccessCheckResult {
  results: Array<{
    path: Path;
    operation: string;
    effect: "allow" | "deny" | "elevate";
    ruleId?: string;
    elevation?: ElevationSpec;
  }>;
}

export interface AccessResolveParams {
  principal?: PrincipalDescriptor;
  sessionRole: SessionRole;
  priorNodes?: PriorNode[];
  routeTarget?: RouteKind;
  targetPath: Path;
  nodeKind?: NodeKind;
  nodeType?: TypeTag;
  locality?: Locality;
  operation: string;
  sideEffects: SideEffect;
  grantId?: string;
}

export interface AccessResolveResult {
  effect: "allow" | "deny" | "elevate";
  ruleId?: string;
  elevation?: ElevationSpec;
  ttlMs?: number;
}

export interface AccessResolveBatchParams {
  context: {
    principal?: PrincipalDescriptor;
    sessionRole: SessionRole;
    priorNodes?: PriorNode[];
  };
  items: Array<{
    targetPath: Path;
    nodeKind?: NodeKind;
    nodeType?: TypeTag;
    operation: string;
    sideEffects: SideEffect;
  }>;
}

export interface AccessResolveBatchResult {
  results: Array<{
    effect: "allow" | "deny" | "elevate";
    ruleId?: string;
    elevation?: ElevationSpec;
  }>;
  ttlMs?: number;
}

export interface AccessGetPolicyParams {
  rootPath?: Path;
  grantId?: string;
}

export interface AccessGetPolicyResult {
  revision: number;
  rules: AccessRule[];
}

export interface AccessSetPolicyParams {
  rules: AccessRule[];
  expectedRevision?: number;
  grantId?: string;
}

export interface AccessSetPolicyResult {
  revision: number;
  ruleCount: number;
}

export interface AccessPatchRulesParams {
  upsert?: AccessRule[];
  removeIds?: string[];
  expectedRevision?: number;
  grantId?: string;
}

export interface AccessPatchRulesResult {
  revision: number;
}

export interface AccessListApprovalsParams {
  status?: "pending" | "approved" | "denied" | "expired";
}

export interface ApprovalSummary {
  approvalId: string;
  status: "pending" | "approved" | "denied" | "expired";
  targetPath: Path;
  operation: string;
  reason: string;
  riskLevel?: "low" | "medium" | "high" | "critical";
  createdAt: string;
  expiresAt: string;
}

export interface AccessListApprovalsResult {
  approvals: ApprovalSummary[];
}

export interface AccessInvalidatedParams {
  paths?: Path[];
  principals?: string[];
  all?: boolean;
}
