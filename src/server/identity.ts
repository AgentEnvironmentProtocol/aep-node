import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomUUID,
  sign,
  verify,
  type KeyObject,
} from "node:crypto";
import { AEP_ERROR_CODES, AepError } from "../core/errors.js";
import { isPathWithin, matchesTypePattern } from "../core/path.js";
import type {
  AepValue,
  CaveatSpec,
  CaveatSummary,
  ElevationLevel,
  IdentityDelegateParams,
  IdentityDelegateResult,
  IdentityRevokeParams,
  IdentityRevokeResult,
  IdentityWhoamiResult,
  Path,
  PrincipalDescriptor,
  SideEffect,
} from "../core/types.js";

export interface AgentKeyPair {
  keyId: string;
  publicKeyPem: string;
  privateKeyPem: string;
}

export interface DelegationRootBlock {
  delegationId: string;
  issuerId: string;
  issuerPublicKey: string;
  subjectKey: string;
  subjectId: string;
  subjectKind: "agent" | "human" | "service" | "device";
  allowedPaths?: Path[];
  allowedTypes?: string[];
  allowedSideEffects?: SideEffect[];
  maxElevation?: ElevationLevel;
  expiresAt: string;
  nonce: string;
  signature: string;
}

export interface DelegationCaveatBlock {
  issuerId: string;
  issuerPublicKey: string;
  subjectKey: string;
  subjectId?: string;
  hopId?: string;
  allowedPaths?: Path[];
  allowedTypes?: string[];
  allowedSideEffects?: SideEffect[];
  maxElevation?: ElevationLevel;
  expiresAt: string;
  nonce: string;
  signature: string;
}

export interface DelegationChainPayload {
  root: DelegationRootBlock;
  caveats: DelegationCaveatBlock[];
}

export interface VerifiedDelegationResult {
  principal: PrincipalDescriptor;
  delegationId: string;
  chain: CaveatSummary[];
  effectiveCaveats: Record<string, AepValue>;
}

const ELEVATION_RANK: Record<ElevationLevel, number> = {
  none: 0,
  confirm: 1,
  elevated: 2,
  admin: 3,
};

function canonicalize(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => canonicalize(v)).join(",")}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalize(obj[k])}`).join(",")}}`;
}

function encodeBase64Url(buf: Buffer | Uint8Array): string {
  return Buffer.from(buf).toString("base64url");
}

function decodeBase64Url(text: string): Buffer {
  return Buffer.from(text, "base64url");
}

export function generateAgentKeyPair(prefix = "aep-key"): AgentKeyPair {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const publicKeyDer = publicKey.export({ type: "spki", format: "der" });
  const publicKeyPem = publicKey.export({ type: "spki", format: "pem" }) as string;
  const privateKeyPem = privateKey.export({ type: "pkcs8", format: "pem" }) as string;
  const keyId = `${prefix}:${encodeBase64Url(publicKeyDer.subarray(-32))}`;
  return { keyId, publicKeyPem, privateKeyPem };
}

function signObject(payload: Record<string, unknown>, privateKeyPem: string): string {
  const data = Buffer.from(canonicalize(payload), "utf8");
  const sig = sign(null, data, createPrivateKey(privateKeyPem));
  return sig.toString("base64url");
}

function verifyObject(
  payload: Record<string, unknown>,
  signatureB64Url: string,
  publicKeyPem: string,
): boolean {
  try {
    const data = Buffer.from(canonicalize(payload), "utf8");
    const sig = Buffer.from(signatureB64Url, "base64url");
    return verify(null, data, createPublicKey(publicKeyPem), sig);
  } catch {
    return false;
  }
}

export function createRootDelegationToken(params: {
  issuerKey: AgentKeyPair;
  issuerId?: string;
  subjectKey: AgentKeyPair | { keyId: string; publicKeyPem?: string };
  subjectId?: string;
  subjectKind?: "agent" | "human" | "service" | "device";
  allowedPaths?: Path[];
  allowedTypes?: string[];
  allowedSideEffects?: SideEffect[];
  maxElevation?: ElevationLevel;
  ttlMs: number;
}): string {
  const expiresAt = new Date(Date.now() + params.ttlMs).toISOString();
  const unsigned: Omit<DelegationRootBlock, "signature"> = {
    delegationId: `del-${randomUUID()}`,
    issuerId: params.issuerId ?? params.issuerKey.keyId,
    issuerPublicKey: params.issuerKey.publicKeyPem,
    subjectKey: params.subjectKey.keyId,
    subjectId: params.subjectId ?? params.subjectKey.keyId,
    subjectKind: params.subjectKind ?? "agent",
    ...(params.allowedPaths ? { allowedPaths: [...params.allowedPaths] } : {}),
    ...(params.allowedTypes ? { allowedTypes: [...params.allowedTypes] } : {}),
    ...(params.allowedSideEffects ? { allowedSideEffects: [...params.allowedSideEffects] } : {}),
    ...(params.maxElevation ? { maxElevation: params.maxElevation } : {}),
    expiresAt,
    nonce: randomUUID(),
  };
  const signature = signObject(unsigned as unknown as Record<string, unknown>, params.issuerKey.privateKeyPem);
  const chain: DelegationChainPayload = {
    root: { ...unsigned, signature },
    caveats: [],
  };
  return encodeBase64Url(Buffer.from(JSON.stringify(chain), "utf8"));
}

export function decodeDelegationToken(token: string): DelegationChainPayload {
  try {
    const raw = decodeBase64Url(token).toString("utf8");
    const parsed = JSON.parse(raw) as DelegationChainPayload;
    if (!parsed || typeof parsed !== "object" || !parsed.root || !Array.isArray(parsed.caveats)) {
      throw new Error("Invalid delegation token structure");
    }
    return parsed;
  } catch (err) {
    throw new AepError(
      AEP_ERROR_CODES.DELEGATION_INVALID,
      `Malformed delegation token: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

function isPathSubset(childPaths: readonly Path[], parentPaths: readonly Path[]): boolean {
  return childPaths.every((cp) => parentPaths.some((pp) => isPathWithin(cp, pp)));
}

function isTypeSubset(childTypes: readonly string[], parentTypes: readonly string[]): boolean {
  return childTypes.every((ct) =>
    parentTypes.some((pt) => pt === "*" || ct === pt || matchesTypePattern(ct, pt)),
  );
}

export function attenuateDelegationToken(params: {
  parentToken: string;
  signerKey: AgentKeyPair;
  issuerId?: string;
  subjectKey: string;
  subjectId?: string;
  caveats: CaveatSpec;
  ttlMs: number;
}): { token: string; delegationId: string; expiresAt: string } {
  const chain = decodeDelegationToken(params.parentToken);
  const expiresAt = params.caveats.expiresAt ?? new Date(Date.now() + params.ttlMs).toISOString();
  const unsigned: Omit<DelegationCaveatBlock, "signature"> = {
    issuerId: params.issuerId ?? params.signerKey.keyId,
    issuerPublicKey: params.signerKey.publicKeyPem,
    subjectKey: params.subjectKey,
    ...(params.subjectId !== undefined ? { subjectId: params.subjectId } : {}),
    ...(params.caveats.hopId !== undefined ? { hopId: params.caveats.hopId } : {}),
    ...(params.caveats.allowedPaths !== undefined
      ? { allowedPaths: [...params.caveats.allowedPaths] }
      : {}),
    ...(params.caveats.allowedTypes !== undefined
      ? { allowedTypes: [...params.caveats.allowedTypes] }
      : {}),
    ...(params.caveats.allowedSideEffects !== undefined
      ? { allowedSideEffects: [...params.caveats.allowedSideEffects] }
      : {}),
    ...(params.caveats.maxElevation !== undefined
      ? { maxElevation: params.caveats.maxElevation }
      : {}),
    expiresAt,
    nonce: params.caveats.nonce ?? randomUUID(),
  };
  const signature = signObject(unsigned as unknown as Record<string, unknown>, params.signerKey.privateKeyPem);
  const nextChain: DelegationChainPayload = {
    root: chain.root,
    caveats: [...chain.caveats, { ...unsigned, signature }],
  };
  const nextToken = encodeBase64Url(Buffer.from(JSON.stringify(nextChain), "utf8"));
  return {
    token: nextToken,
    delegationId: chain.root.delegationId,
    expiresAt,
  };
}

export function verifyDelegationChain(
  token: string,
  options?: { isRevoked?: (delegationId: string) => boolean },
): VerifiedDelegationResult {
  const chain = decodeDelegationToken(token);
  const { root, caveats } = chain;

  if (options?.isRevoked?.(root.delegationId)) {
    throw new AepError(
      AEP_ERROR_CODES.DELEGATION_INVALID,
      `Delegation "${root.delegationId}" has been revoked`,
    );
  }

  const { signature: rootSig, ...rootUnsigned } = root;
  if (!verifyObject(rootUnsigned as unknown as Record<string, unknown>, rootSig, root.issuerPublicKey)) {
    throw new AepError(AEP_ERROR_CODES.DELEGATION_INVALID, "Invalid root delegation signature");
  }
  const now = Date.now();
  const rootExp = Date.parse(root.expiresAt);
  if (!Number.isFinite(rootExp) || rootExp <= now) {
    throw new AepError(AEP_ERROR_CODES.DELEGATION_INVALID, "Root delegation expired");
  }

  let effectivePaths = root.allowedPaths ? [...root.allowedPaths] : undefined;
  let effectiveTypes = root.allowedTypes ? [...root.allowedTypes] : undefined;
  let effectiveSideEffects = root.allowedSideEffects ? [...root.allowedSideEffects] : undefined;
  let effectiveMaxElevation = root.maxElevation;
  let effectiveExpiresAtMs = rootExp;
  let currentHolderKey = root.subjectKey;
  let currentSubjectId = root.subjectId;
  let delegatorId: string | undefined = root.issuerId;

  const summaryChain: CaveatSummary[] = [];

  for (let i = 0; i < caveats.length; i += 1) {
    const block = caveats[i]!;
    const { signature: blockSig, ...blockUnsigned } = block;
    if (!verifyObject(blockUnsigned as unknown as Record<string, unknown>, blockSig, block.issuerPublicKey)) {
      throw new AepError(
        AEP_ERROR_CODES.DELEGATION_INVALID,
        `Invalid signature on CaveatBlock[${i}]`,
      );
    }
    const derivedIssuerKey = `aep-key:${encodeBase64Url(
      createPublicKey(block.issuerPublicKey).export({ type: "spki", format: "der" }).subarray(-32),
    )}`;
    if (block.issuerId !== currentHolderKey && derivedIssuerKey !== currentHolderKey) {
      throw new AepError(
        AEP_ERROR_CODES.DELEGATION_INVALID,
        `CaveatBlock[${i}] issuer does not match prior subjectKey "${currentHolderKey}"`,
      );
    }

    const blockExp = Date.parse(block.expiresAt);
    if (!Number.isFinite(blockExp) || blockExp <= now) {
      throw new AepError(AEP_ERROR_CODES.DELEGATION_INVALID, `CaveatBlock[${i}] expired`);
    }
    if (blockExp > effectiveExpiresAtMs) {
      throw new AepError(
        AEP_ERROR_CODES.DELEGATION_INVALID,
        `CaveatBlock[${i}] cannot extend expiresAt beyond parent block`,
      );
    }
    effectiveExpiresAtMs = blockExp;

    if (block.allowedPaths) {
      if (effectivePaths && !isPathSubset(block.allowedPaths, effectivePaths)) {
        throw new AepError(
          AEP_ERROR_CODES.DELEGATION_INVALID,
          `CaveatBlock[${i}] widens allowedPaths`,
        );
      }
      effectivePaths = [...block.allowedPaths];
    }

    if (block.allowedTypes) {
      if (effectiveTypes && !isTypeSubset(block.allowedTypes, effectiveTypes)) {
        throw new AepError(
          AEP_ERROR_CODES.DELEGATION_INVALID,
          `CaveatBlock[${i}] widens allowedTypes`,
        );
      }
      effectiveTypes = [...block.allowedTypes];
    }

    if (block.allowedSideEffects) {
      if (
        effectiveSideEffects &&
        !block.allowedSideEffects.every((se) => effectiveSideEffects!.includes(se))
      ) {
        throw new AepError(
          AEP_ERROR_CODES.DELEGATION_INVALID,
          `CaveatBlock[${i}] widens allowedSideEffects`,
        );
      }
      effectiveSideEffects = [...block.allowedSideEffects];
    }

    if (block.maxElevation !== undefined) {
      if (
        effectiveMaxElevation !== undefined &&
        ELEVATION_RANK[block.maxElevation] > ELEVATION_RANK[effectiveMaxElevation]
      ) {
        throw new AepError(
          AEP_ERROR_CODES.DELEGATION_INVALID,
          `CaveatBlock[${i}] widens maxElevation`,
        );
      }
      effectiveMaxElevation = block.maxElevation;
    }

    delegatorId = block.issuerId;
    currentHolderKey = block.subjectKey;
    currentSubjectId = block.subjectId ?? block.subjectKey;

    summaryChain.push({
      issuerId: block.issuerId,
      subjectKey: block.subjectKey,
      ...(block.hopId !== undefined ? { hopId: block.hopId } : {}),
      ...(block.allowedPaths !== undefined ? { allowedPaths: [...block.allowedPaths] } : {}),
      ...(block.allowedTypes !== undefined ? { allowedTypes: [...block.allowedTypes] } : {}),
      ...(block.allowedSideEffects !== undefined
        ? { allowedSideEffects: [...block.allowedSideEffects] }
        : {}),
      ...(block.maxElevation !== undefined ? { maxElevation: block.maxElevation } : {}),
      expiresAt: block.expiresAt,
      nonce: block.nonce,
    });
  }

  const effectiveCaveats: Record<string, AepValue> = {
    ...(effectivePaths !== undefined ? { allowedPaths: effectivePaths } : {}),
    ...(effectiveTypes !== undefined ? { allowedTypes: effectiveTypes } : {}),
    ...(effectiveSideEffects !== undefined ? { allowedSideEffects: effectiveSideEffects } : {}),
    ...(effectiveMaxElevation !== undefined ? { maxElevation: effectiveMaxElevation } : {}),
    expiresAt: new Date(effectiveExpiresAtMs).toISOString(),
  };

  return {
    principal: {
      id: currentSubjectId,
      kind: root.subjectKind,
      keyId: currentHolderKey,
      ...(delegatorId !== undefined ? { delegatorId } : {}),
      effectiveCaveats,
    },
    delegationId: root.delegationId,
    chain: summaryChain,
    effectiveCaveats,
  };
}

export function signChannelBinding(
  delegationToken: string,
  tlsExporterOrNonce: string,
  sessionContext: string,
  privateKeyPem: string,
): string {
  const tokenHash = createHash("sha256").update(delegationToken).digest("hex");
  const payload = Buffer.from(`${tokenHash}||${tlsExporterOrNonce}||${sessionContext}`, "utf8");
  return sign(null, payload, createPrivateKey(privateKeyPem)).toString("base64url");
}

export function verifyChannelBinding(
  delegationToken: string,
  tlsExporterOrNonce: string,
  sessionContext: string,
  signatureB64Url: string,
  publicKey: KeyObject | string,
): boolean {
  try {
    const tokenHash = createHash("sha256").update(delegationToken).digest("hex");
    const payload = Buffer.from(`${tokenHash}||${tlsExporterOrNonce}||${sessionContext}`, "utf8");
    const keyObj = typeof publicKey === "string" ? createPublicKey(publicKey) : publicKey;
    return verify(null, payload, keyObj, Buffer.from(signatureB64Url, "base64url"));
  } catch {
    return false;
  }
}

export class IdentityManager {
  private readonly revoked = new Map<string, { revokedAt: string; reason?: string }>();
  private readonly sessionTokens = new Map<
    string,
    { token: string; verified: VerifiedDelegationResult; channelBound: boolean }
  >();
  private readonly signingKeys = new Map<string, AgentKeyPair>();

  registerKeyPair(pair: AgentKeyPair): void {
    this.signingKeys.set(pair.keyId, pair);
  }

  isRevoked(delegationId: string): boolean {
    return this.revoked.has(delegationId);
  }

  authenticateDelegationToken(
    sessionId: string,
    token: string,
    channelBound = false,
  ): VerifiedDelegationResult {
    const verified = verifyDelegationChain(token, {
      isRevoked: (id) => this.isRevoked(id),
    });
    this.sessionTokens.set(sessionId, { token, verified, channelBound });
    return verified;
  }

  whoami(sessionId: string, fallbackPrincipal?: PrincipalDescriptor): IdentityWhoamiResult {
    const entry = this.sessionTokens.get(sessionId);
    if (entry) {
      if (this.isRevoked(entry.verified.delegationId)) {
        throw new AepError(
          AEP_ERROR_CODES.DELEGATION_INVALID,
          `Delegation "${entry.verified.delegationId}" has been revoked`,
        );
      }
      return {
        principal: structuredClone(entry.verified.principal),
        delegationChain: structuredClone(entry.verified.chain),
        effectiveCaveats: structuredClone(entry.verified.effectiveCaveats),
        channelBound: entry.channelBound,
      };
    }
    return {
      principal: fallbackPrincipal ?? { id: "anonymous", kind: "agent" },
      delegationChain: [],
      effectiveCaveats: {},
      channelBound: false,
    };
  }

  delegate(
    sessionId: string,
    params: IdentityDelegateParams,
    signerKey?: AgentKeyPair,
  ): IdentityDelegateResult {
    const entry = this.sessionTokens.get(sessionId);
    if (!entry) {
      throw new AepError(
        AEP_ERROR_CODES.AUTHENTICATION_REQUIRED,
        "No active delegation chain on session to attenuate",
      );
    }
    const key =
      signerKey ??
      (entry.verified.principal.keyId ? this.signingKeys.get(entry.verified.principal.keyId) : undefined);
    if (!key) {
      throw new AepError(
        AEP_ERROR_CODES.INVALID_PARAMS,
        "Signer key pair required to attenuate delegation chain",
      );
    }
    const res = attenuateDelegationToken({
      parentToken: entry.token,
      signerKey: key,
      subjectKey: params.subjectKey,
      subjectId: params.subjectId,
      caveats: params.caveats,
      ttlMs: params.ttlMs,
    });
    // Validate resulting chain immediately to enforce monotonic narrowing
    verifyDelegationChain(res.token, { isRevoked: (id) => this.isRevoked(id) });
    return res;
  }

  revoke(params: IdentityRevokeParams): IdentityRevokeResult & { revokedAt: string } {
    const revokedAt = new Date().toISOString();
    this.revoked.set(params.delegationId, {
      revokedAt,
      ...(params.reason !== undefined ? { reason: params.reason } : {}),
    });
    return {
      revoked: true,
      delegationId: params.delegationId,
      revokedAt,
    };
  }
}
