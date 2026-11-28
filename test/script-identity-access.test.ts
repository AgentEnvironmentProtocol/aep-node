import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AEP_ERROR_CODES, AepError, type IdentityRevokedParams } from "aep-node";
import { AepClient } from "aep-node/client";
import {
  AepServer,
  IdentityManager,
  attenuateDelegationToken,
  createRootDelegationToken,
  generateAgentKeyPair,
  signChannelBinding,
  verifyChannelBinding,
  verifyDelegationChain,
} from "aep-node/server";
import { createMemoryTransportPair } from "aep-node/transport";

// Minimal valid WASM module exporting `run(i32) -> i32` returning `arg + 10`
const ADD_TEN_WASM = new Uint8Array([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
  0x01, 0x06, 0x01, 0x60, 0x01, 0x7f, 0x01, 0x7f,
  0x03, 0x02, 0x01, 0x00,
  0x07, 0x07, 0x01, 0x03, 0x72, 0x75, 0x6e, 0x00, 0x00,
  0x0a, 0x09, 0x01, 0x07, 0x00, 0x20, 0x00, 0x41, 0x0a, 0x6a, 0x0b,
]);

describe("aep-script, aep-identity, and aep-access", () => {
  it("executes JS and WASM scripts in sandbox, enforces capabilities/limits, and defines dynamic methods", async () => {
    const server = new AepServer({
      profile: "aep-full",
      scripting: {
        enabled: true,
        allowServerExecution: true,
        allowClientExecution: false,
        engines: ["js", "wasm"],
      },
      body: [
        {
          id: "data",
          kind: "ou",
          children: [
            {
              id: "counter",
              kind: "data",
              type: "data/record",
              state: { value: 10 },
              methods: [
                { name: "read", sideEffects: "read" },
                { name: "inc", sideEffects: "write" },
              ],
            },
            {
              id: "secret",
              kind: "data",
              type: "data/record",
              state: { value: "top-secret" },
            },
          ],
        },
      ],
    });
    server.registerMethod("/data/counter", "inc", async (_params, ctx) => {
      const next = Number(ctx.node.state?.value ?? 0) + 1;
      await ctx.updateNode("/data/counter", (prev) => ({
        ...prev,
        state: { ...(prev.state ?? {}), value: next },
      }));
      return { value: next };
    });

    const [ct, st] = createMemoryTransportPair();
    const handle = server.accept(st);
    const client = await AepClient.connect(ct);

    // 1. JS script reads /data/counter and computes sum with input
    const jsRes = await client.execScript({
      engine: "js",
      code: `
        const res = await aep.get("/data/counter");
        return { count: res.node.state.value + input.add };
      `,
      input: { add: 5 },
      capabilities: {
        allowedPaths: ["/data/counter"],
        allowedSideEffects: ["read"],
      },
    });
    assert.deepEqual(jsRes.output, { count: 15 });

    // 2. WASM module execution
    const wasmRes = await client.execScript({
      engine: "wasm",
      code: ADD_TEN_WASM,
      entry: "run",
      input: 32,
      capabilities: {
        allowedPaths: ["/data"],
        allowedSideEffects: ["none"],
      },
    });
    assert.equal(wasmRes.output, 42);

    // 3. Sandbox violations & compilation / limit errors
    await assert.rejects(
      () =>
        client.execScript({
          engine: "js",
          code: 'return await aep.get("/data/secret");',
          capabilities: {
            allowedPaths: ["/data/counter"],
            allowedSideEffects: ["read"],
          },
        }),
      (err: unknown) => err instanceof AepError && err.code === AEP_ERROR_CODES.SCRIPT_SANDBOX_VIOLATION,
    );

    await assert.rejects(
      () =>
        client.execScript({
          engine: "js",
          code: 'return await aep.invoke("/data/counter", "inc");',
          capabilities: {
            allowedPaths: ["/data/counter"],
            allowedSideEffects: ["read"],
          },
        }),
      (err: unknown) => err instanceof AepError && err.code === AEP_ERROR_CODES.SCRIPT_SANDBOX_VIOLATION,
    );

    await assert.rejects(
      () =>
        client.execScript({
          engine: "js",
          code: "const broken = (; return broken;",
          capabilities: { allowedPaths: ["/data"], allowedSideEffects: ["read"] },
        }),
      (err: unknown) => err instanceof AepError && err.code === AEP_ERROR_CODES.SCRIPT_COMPILATION_ERROR,
    );

    await assert.rejects(
      () =>
        client.execScript({
          engine: "js",
          code: 'await aep.get("/data/counter"); return await aep.get("/data/counter");',
          capabilities: {
            allowedPaths: ["/data/counter"],
            allowedSideEffects: ["read"],
            maxCalls: 1,
          },
        }),
      (err: unknown) => err instanceof AepError && err.code === AEP_ERROR_CODES.SCRIPT_LIMIT_EXCEEDED,
    );

    // Server -> client script.exec rejected by client guardrail (allowClientExecution=false by default)
    await assert.rejects(
      () =>
        server.sendDownstreamRequest(
          handle.sessionId,
          "script.exec",
          {
            engine: "js",
            code: "return 1;",
            capabilities: { allowedPaths: ["/"], allowedSideEffects: ["none"] },
          },
          { target: "downstream" },
        ),
      (err: unknown) =>
        err instanceof AepError &&
        (err.code === AEP_ERROR_CODES.DOWNSTREAM_EXPORT_DISABLED ||
          err.code === AEP_ERROR_CODES.SCRIPT_SANDBOX_VIOLATION),
    );

    // 4. script.defineMethod -> script.listMethods -> node.invoke -> script.removeMethod
    const defRes = await client.defineScriptMethod({
      targetPath: "/data/counter",
      methodName: "doubleValue",
      sideEffects: "read",
      engine: "js",
      code: 'const n = await aep.get("/data/counter"); return n.node.state.value * 2;',
      capabilities: {
        allowedPaths: ["/data/counter"],
        allowedSideEffects: ["read"],
      },
      scope: "session",
    });
    assert.equal(defRes.methodName, "doubleValue");

    const listed = await client.listScriptMethods({ rootPath: "/data" });
    assert.ok(listed.methods.some((m) => m.methodName === "doubleValue"));

    const invoked = await client.invoke<number>("/data/counter", "doubleValue");
    assert.equal(invoked.result, 20);

    const removed = await client.removeScriptMethod({
      targetPath: "/data/counter",
      methodName: "doubleValue",
    });
    assert.equal(removed.removed, true);

    await client.close();
    await server.close();
  });

  it("verifies Ed25519 agent delegation chains, monotonic attenuation, channel binding, and live revocation", async () => {
    const rootKey = generateAgentKeyPair("aep-key");
    const orchestratorKey = generateAgentKeyPair("aep-key");
    const subAgentKey = generateAgentKeyPair("aep-key");

    const rootToken = createRootDelegationToken({
      issuerKey: rootKey,
      issuerId: "human:alice",
      subjectKey: orchestratorKey,
      subjectId: "agent:orchestrator",
      allowedPaths: ["/workspace"],
      allowedSideEffects: ["read", "write"],
      maxElevation: "elevated",
      ttlMs: 60_000,
    });

    const childRes = attenuateDelegationToken({
      parentToken: rootToken,
      signerKey: orchestratorKey,
      subjectKey: subAgentKey.keyId,
      subjectId: "agent:worker",
      caveats: {
        hopId: "hop-1",
        allowedPaths: ["/workspace/docs"],
        allowedSideEffects: ["read"],
        maxElevation: "confirm",
      },
      ttlMs: 30_000,
    });

    const verified = verifyDelegationChain(childRes.token);
    assert.equal(verified.principal.id, "agent:worker");
    assert.equal(verified.chain.length, 1);
    assert.equal(verified.effectiveCaveats["maxElevation"], "confirm");

    // Attempting to widen allowedPaths outside parent scope fails with DELEGATION_INVALID
    const widened = attenuateDelegationToken({
      parentToken: rootToken,
      signerKey: orchestratorKey,
      subjectKey: subAgentKey.keyId,
      caveats: {
        allowedPaths: ["/etc/secrets"],
      },
      ttlMs: 10_000,
    });
    assert.throws(
      () => verifyDelegationChain(widened.token),
      (err: unknown) => err instanceof AepError && err.code === AEP_ERROR_CODES.DELEGATION_INVALID,
    );

    // Channel binding signature verification
    const sig = signChannelBinding(childRes.token, "tls-exporter-1", "sess-1", orchestratorKey.privateKeyPem);
    assert.equal(
      verifyChannelBinding(childRes.token, "tls-exporter-1", "sess-1", sig, orchestratorKey.publicKeyPem),
      true,
    );
    assert.equal(
      verifyChannelBinding(childRes.token, "tls-exporter-other", "sess-1", sig, orchestratorKey.publicKeyPem),
      false,
    );

    // Server handshake with aep-identity delegation token, identity.whoami, identity.delegate, identity.revoke
    const identityManager = new IdentityManager();
    identityManager.registerKeyPair(subAgentKey);

    const server = new AepServer({
      profile: "aep-full",
      identity: identityManager,
      security: { allowedModes: ["bearer", "unauthenticated"] },
      body: [{ id: "workspace", kind: "ou", children: [{ id: "docs", kind: "ou" }] }],
    });

    const [ct, st] = createMemoryTransportPair();
    server.accept(st);
    const client = await AepClient.connect(ct, {
      security: { mode: "bearer", token: childRes.token, channelBound: true },
    });

    const revEvents: IdentityRevokedParams[] = [];
    client.onIdentityRevoked((ev) => revEvents.push(ev));

    const who = await client.whoami();
    assert.equal(who.principal.id, "agent:worker");
    assert.equal(who.delegationChain.length, 1);
    assert.equal(who.channelBound, true);

    const grandchildKey = generateAgentKeyPair("aep-key");
    const grandchild = await client.delegateIdentity({
      subjectKey: grandchildKey.keyId,
      subjectId: "agent:leaf",
      caveats: {
        allowedPaths: ["/workspace/docs"],
        allowedSideEffects: ["read"],
        maxElevation: "none",
      },
      ttlMs: 10_000,
    });
    const verifiedGrandchild = verifyDelegationChain(grandchild.token);
    assert.equal(verifiedGrandchild.chain.length, 2);

    const revoked = await client.revokeIdentity({
      delegationId: childRes.delegationId,
      reason: "task finished",
    });
    assert.equal(revoked.revoked, true);
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(revEvents.some((e) => e.delegationId === childRes.delegationId));

    await assert.rejects(
      () => client.whoami(),
      (err: unknown) => err instanceof AepError && err.code === AEP_ERROR_CODES.DELEGATION_INVALID,
    );

    await client.close();
    await server.close();
  });

  it("enforces aep-access PEP/PDP rules, remote hook fail-closed, policy patching, and approval workflows", async () => {
    // 1. Local static rules + policy management RPCs + access.invalidated notification
    const accessServer = new AepServer({
      profile: "aep-full",
      security: {
        allowedModes: ["unauthenticated"],
        elevation: { enabled: true },
      },
      authorizationHook: {
        mode: "local-static",
        rules: [
          {
            id: "allow-read-all",
            priority: 1,
            paths: ["/**"],
            operations: ["status", "tree.get", "tree.query", "node.get"],
            sideEffects: ["read"],
            effect: "allow",
          },
          {
            id: "deny-prod-write",
            priority: 10,
            paths: ["/prod/**"],
            operations: ["deploy"],
            sideEffects: ["write"],
            effect: "deny",
          },
        ],
      },
      body: [
        {
          id: "prod",
          kind: "api",
          type: "api/service",
          methods: [
            { name: "status", sideEffects: "read" },
            { name: "deploy", sideEffects: "write" },
          ],
        },
      ],
    });
    accessServer.registerMethod("/prod", "status", () => ({ ok: true }));
    accessServer.registerMethod("/prod", "deploy", () => ({ deployed: true }));

    const [ct1, st1] = createMemoryTransportPair();
    accessServer.accept(st1);
    const client = await AepClient.connect(ct1);

    const statusRes = await client.invoke<{ ok: boolean }>("/prod", "status");
    assert.equal(statusRes.result.ok, true);

    await assert.rejects(
      () => client.invoke("/prod", "deploy"),
      (err: unknown) => err instanceof AepError && err.code === AEP_ERROR_CODES.ACCESS_DENIED,
    );

    const checkRes = await client.checkAccess({
      items: [
        { path: "/prod", operation: "status", sideEffects: "read" },
        { path: "/prod", operation: "deploy", sideEffects: "write" },
      ],
    });
    assert.equal(checkRes.results[0]?.effect, "allow");
    assert.equal(checkRes.results[1]?.effect, "deny");

    const invalidations: Array<{ paths?: string[] }> = [];
    client.onAccessInvalidated((ev) => invalidations.push(ev));

    // Policy admin operations require admin elevation
    await assert.rejects(
      () => client.getAccessPolicy(),
      (err: unknown) => err instanceof AepError && err.code === AEP_ERROR_CODES.ELEVATION_REQUIRED,
    );

    const adminGrant = await client.elevate({
      targetPath: "/",
      level: "admin",
      scopes: ["access.getPolicy", "access.patchRules", "access.setPolicy"],
      reason: "Policy administration test",
      singleUse: false,
      factor: { type: "token", proof: "admin-tok" },
    });
    assert.equal(adminGrant.status, "granted");

    const pol = await client.getAccessPolicy({ grantId: adminGrant.grantId });
    assert.equal(pol.rules.length, 2);

    const patched = await client.patchAccessRules({
      removeIds: ["deny-prod-write"],
      upsert: [
        {
          id: "allow-prod-write",
          priority: 20,
          paths: ["/prod/**"],
          operations: ["deploy"],
          sideEffects: ["write"],
          effect: "allow",
        },
      ],
      expectedRevision: pol.revision,
      grantId: adminGrant.grantId,
    });
    assert.equal(patched.revision, pol.revision + 1);

    const deployNow = await client.invoke<{ deployed: boolean }>("/prod", "deploy");
    assert.equal(deployNow.result.deployed, true);

    const replaced = await client.setAccessPolicy({
      rules: [
        {
          id: "allow-all",
          priority: 1,
          paths: ["/**"],
          effect: "allow",
        },
      ],
      expectedRevision: patched.revision,
      grantId: adminGrant.grantId,
    });
    assert.equal(replaced.ruleCount, 1);
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(invalidations.length >= 1);

    await client.close();
    await accessServer.close();

    // 2. External resolver fail-closed -> AUTHORIZATION_HOOK_UNAVAILABLE
    const failClosedServer = new AepServer({
      profile: "aep-full",
      authorizationHook: {
        mode: "external",
        failClosed: true,
        remoteResolver: () => {
          throw new Error("PDP unreachable");
        },
      },
      body: [
        {
          id: "svc",
          kind: "api",
          type: "api/service",
          methods: [{ name: "ping", sideEffects: "read" }],
        },
      ],
    });
    failClosedServer.registerMethod("/svc", "ping", () => ({ ok: true }));

    const [ctExt, stExt] = createMemoryTransportPair();
    failClosedServer.accept(stExt);
    const extClient = await AepClient.connect(ctExt);
    await assert.rejects(
      () => extClient.invoke("/svc", "ping"),
      (err: unknown) =>
        err instanceof AepError && err.code === AEP_ERROR_CODES.AUTHORIZATION_HOOK_UNAVAILABLE,
    );
    await extClient.close();
    await failClosedServer.close();

    // 3. Downstream approval workflow (approved, denied, listApprovals, and APPROVAL_TIMEOUT)
    const approvalServer = new AepServer({
      profile: "aep-full",
      approvalHook: { enabled: true, target: "downstream-client", timeoutMs: 80 },
      body: [{ id: "ops", kind: "api", type: "api/service" }],
    });

    let nextDecision: "approved" | "denied" | "hang" = "approved";
    const [ctApp, stApp] = createMemoryTransportPair();
    const appHandle = approvalServer.accept(stApp);
    const appClient = await AepClient.connect(ctApp, {
      onApprovalRequest: async (req) => {
        if (nextDecision === "hang") {
          return await new Promise(() => undefined);
        }
        return { decision: nextDecision, comment: `reviewed ${req.operation}` };
      },
    });

    const approved = await approvalServer.requestApproval(appHandle.sessionId, {
      targetPath: "/ops",
      operation: "node.invoke",
      reason: "Scale cluster",
      riskLevel: "high",
    });
    assert.equal(approved.decision, "approved");

    nextDecision = "denied";
    await assert.rejects(
      () =>
        approvalServer.requestApproval(appHandle.sessionId, {
          targetPath: "/ops",
          operation: "node.invoke",
          reason: "Delete prod DB",
          riskLevel: "critical",
        }),
      (err: unknown) => err instanceof AepError && err.code === AEP_ERROR_CODES.APPROVAL_DENIED,
    );

    const approvalsList = await appClient.listApprovals();
    assert.equal(approvalsList.approvals.length, 2);

    nextDecision = "hang";
    await assert.rejects(
      () =>
        approvalServer.requestApproval(appHandle.sessionId, {
          targetPath: "/ops",
          operation: "node.invoke",
          reason: "Slow operator",
        }),
      (err: unknown) => err instanceof AepError && err.code === AEP_ERROR_CODES.APPROVAL_TIMEOUT,
    );

    await appClient.close();
    await approvalServer.close();
  });
});
