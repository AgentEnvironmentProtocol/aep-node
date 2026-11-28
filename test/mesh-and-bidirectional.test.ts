import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AEP_ERROR_CODES, AepError, HEAD_KEYS, type MountAttachedParams, type MountDetachedParams } from "aep-node";
import { AepClient } from "aep-node/client";
import { AepServer } from "aep-node/server";
import { createMemoryTransportPair } from "aep-node/transport";

describe("aep-mesh: DAG Composition, Bidirectional Exports, Dynamic Mounts, and Siblings", () => {
  it("prevents priorNodes transitive cycles and isolates diamond DAG aliases with aep.origin", async () => {
    // 1. priorNodes cycle detection (session.initialize carries upstream priorNodes)
    const leaf = new AepServer({
      originId: "origin-root",
      body: [{ id: "node", kind: "ou" }],
    });
    const [ctCycle, stCycle] = createMemoryTransportPair();
    leaf.accept(stCycle);
    const badClient = new AepClient(ctCycle, {
      priorNodes: [{ hopId: "origin-other" }, { hopId: "origin-root" }],
    });
    await assert.rejects(
      () => badClient.initialize(),
      (err: unknown) => err instanceof AepError && err.code === AEP_ERROR_CODES.MOUNT_CYCLE,
    );
    await badClient.close();

    // 2. Diamond DAG: shared service mounted at two distinct anchors with isolateUids
    const sharedSrv = new AepServer({
      originId: "shared-origin",
      body: [
        {
          id: "panel",
          kind: "interface",
          type: "ui/window",
          children: [
            {
              id: "widget",
              uid: "uid-shared-widget",
              kind: "view",
              type: "view/text",
              state: { value: "shared" },
            },
          ],
        },
      ],
    });
    const hostSrv = new AepServer({
      originId: "host-origin",
      body: [
        { id: "slot-a", kind: "ou" },
        { id: "slot-b", kind: "ou" },
      ],
    });

    const [cA, sA] = createMemoryTransportPair();
    sharedSrv.accept(sA);
    await hostSrv.mount({
      anchorPath: "/slot-a",
      client: new AepClient(cA),
      mountKey: "mA",
      isolateUids: true,
    });

    const [cB, sB] = createMemoryTransportPair();
    sharedSrv.accept(sB);
    await hostSrv.mount({
      anchorPath: "/slot-b",
      client: new AepClient(cB),
      mountKey: "mB",
      isolateUids: true,
    });

    const [agentCt, agentSt] = createMemoryTransportPair();
    hostSrv.accept(agentSt);
    const agent = await AepClient.connect(agentCt, {
      priorNodes: [{ hopId: "agent-relay" }],
    });

    const nodeA = await agent.getNode("/slot-a/panel/widget");
    const nodeB = await agent.getNode("/slot-b/panel/widget");
    assert.notEqual(nodeA.node.uid, nodeB.node.uid);
    assert.deepEqual(nodeA.node.meta?.["aep.origin"], {
      providerId: "mA",
      originUid: "uid-shared-widget",
      originPath: "/panel/widget",
    });
    assert.deepEqual(nodeB.node.meta?.["aep.origin"], {
      providerId: "mB",
      originUid: "uid-shared-widget",
      originPath: "/panel/widget",
    });
    assert.deepEqual(agent.head[HEAD_KEYS.PRIOR_NODES], [{ hopId: "agent-relay" }]);

    await agent.close();
    await hostSrv.close();
    await sharedSrv.close();
    await leaf.close();
  });

  it("supports downstreamExport reverse calls and blocks disabled downstream exports", async () => {
    const server = new AepServer({
      body: [{ id: "coordinator", kind: "ou" }],
    });

    // Client 1: downstreamExport disabled
    const [c1, s1] = createMemoryTransportPair();
    const h1 = server.accept(s1);
    const passiveClient = await AepClient.connect(c1);
    await assert.rejects(
      () => server.sendDownstreamRequest(h1.sessionId, "node.invoke", { path: "/tool", method: "run" }),
      (err: unknown) =>
        err instanceof AepError && err.code === AEP_ERROR_CODES.DOWNSTREAM_EXPORT_DISABLED,
    );
    await passiveClient.close();

    // Client 2: downstreamExport enabled with callable tool + sense channel
    const [c2, s2] = createMemoryTransportPair();
    const h2 = server.accept(s2);
    const exportingClient = await AepClient.connect(c2, {
      downstreamExport: {
        enabled: true,
        treeType: "tools/client-workspace",
        body: [
          {
            id: "local-tool",
            kind: "api",
            type: "api/service",
            methods: [{ name: "summarize", sideEffects: "read" }],
          },
        ],
        onInvoke: (path, method, params) => ({
          ranOnClient: true,
          path,
          method,
          input: params,
        }),
      },
    });

    assert.equal(exportingClient.isInitialized, true);
    const revResult = await server.sendDownstreamRequest<{
      path: string;
      method: string;
      result: {
        ranOnClient: boolean;
        path: string;
        method: string;
        input: unknown;
      };
    }>(h2.sessionId, "node.invoke", {
      path: "/local-tool",
      method: "summarize",
      params: { text: "hello" },
    });
    assert.equal(revResult.result.ranOnClient, true);
    assert.equal(revResult.result.path, "/local-tool");
    assert.equal(revResult.result.method, "summarize");

    await exportingClient.close();
    await server.close();
  });

  it("supports dynamic push/pull tree.mount, tree.listMounts, tree.unmount, sibling routing, and peer.connect", async () => {
    const extServer = new AepServer({
      originId: "ext-plugin",
      treeType: "service/weather",
      body: [
        {
          id: "weather-api",
          kind: "api",
          type: "api/service",
          children: [
            {
              id: "forecast",
              kind: "endpoint",
              type: "api/resource",
              methods: [{ name: "today", sideEffects: "read" }],
            },
          ],
        },
      ],
    });
    extServer.registerMethod("/weather-api/forecast", "today", () => ({ tempC: 21 }));

    const coordinator = new AepServer({
      originId: "coord",
      dynamicMounts: { enabled: true, allowPushMounts: true, maxMounts: 8 },
      connectionResolver: async (conn) => {
        if (conn === "weather-conn") {
          const [ec, es] = createMemoryTransportPair();
          extServer.accept(es);
          return new AepClient(ec);
        }
        throw new Error(`Unknown connection: ${String(conn)}`);
      },
      peerBroker: async (params) => ({
        peerSessionId: `peer-${params.targetSiblingId}`,
        transport: "wss",
        uri: `wss://mesh.local/peers/${params.targetSiblingId}`,
        peerToken: "peer-tok-abc",
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      }),
      body: [
        { id: "plugins", kind: "ou" },
        { id: "agents", kind: "ou" },
      ],
    });

    const [ctA, stA] = createMemoryTransportPair();
    const [ctB, stB] = createMemoryTransportPair();
    coordinator.accept(stA);
    coordinator.accept(stB);

    const attached: MountAttachedParams[] = [];
    const detached: MountDetachedParams[] = [];
    const controller = await AepClient.connect(ctA, {
      session: { role: "controller" },
      capabilities: { sessions: { policy: "multi-controller" } },
    });
    const peerAgent = await AepClient.connect(ctB, {
      session: { role: "controller" },
      downstreamExport: {
        enabled: true,
        body: [
          {
            id: "helper",
            kind: "api",
            type: "api/service",
            methods: [{ name: "ping", sideEffects: "read" }],
          },
        ],
        onInvoke: () => ({ pong: "from-sibling" }),
      },
    });
    controller.onMountAttached((ev) => attached.push(ev));
    controller.onMountDetached((ev) => detached.push(ev));

    // 1. Dynamic pull mount via tree.mount + query + invoke
    const pullRes = await controller.mount({
      mode: "pull",
      anchorPath: "/plugins/weather",
      connection: "weather-conn",
      treeType: "service/weather",
    });
    assert.equal(pullRes.status, "mounted");
    const weather = await controller.invoke<{ tempC: number }>(
      "/plugins/weather/weather-api/forecast",
      "today",
    );
    assert.equal(weather.result.tempC, 21);

    // 2. Dynamic push mount
    const pushRes = await controller.mount({
      mode: "push",
      anchorPath: "/plugins/static-notes",
      treeType: "notes/bundle",
      body: [{ id: "note-1", kind: "data", type: "data/record", state: { value: "pinned" } }],
    });
    assert.equal(pushRes.status, "mounted");
    const noteNode = await controller.getNode("/plugins/static-notes/note-1");
    assert.equal(noteNode.node.state?.value, "pinned");

    const listed = await controller.listMounts();
    assert.equal(listed.mounts.length, 2);

    // 3. Push mount from peerAgent becomes discoverable via tree.siblings and peer.connect
    await peerAgent.mount({
      mode: "push",
      anchorPath: "/agents/worker-b",
      treeType: "agent/worker",
      body: [
        {
          id: "ping-api",
          kind: "api",
          type: "api/service",
          methods: [{ name: "hello", sideEffects: "read" }],
        },
      ],
    });
    const siblings = await controller.listSiblings({ path: "/agents" });
    assert.ok(siblings.siblings.some((s) => s.anchorPath === "/agents/worker-b"));
    const targetSibling = siblings.siblings.find((s) => s.anchorPath === "/agents/worker-b")!;

    const peerCreds = await controller.peerConnect({
      targetSiblingId: targetSibling.siblingId,
      requestedProtocols: ["aep-core", "aep-mesh"],
    });
    assert.equal(peerCreds.transport, "wss");
    assert.ok(peerCreds.peerToken.length > 0);

    // Missing sibling throws SIBLING_NOT_FOUND
    await assert.rejects(
      () =>
        controller.peerConnect({
          targetSiblingId: "no-such-sibling",
          requestedProtocols: ["aep-core"],
        }),
      (err: unknown) => err instanceof AepError && err.code === AEP_ERROR_CODES.SIBLING_NOT_FOUND,
    );

    // Unmount
    const unmounted = await controller.unmount({ anchorPath: "/plugins/weather" });
    assert.equal(unmounted.unmounted, true);
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(attached.some((e) => e.anchorPath === "/plugins/weather"));
    assert.ok(detached.some((e) => e.anchorPath === "/plugins/weather"));

    await assert.rejects(
      () => controller.unmount({ anchorPath: "/plugins/weather" }),
      (err: unknown) => err instanceof AepError && err.code === AEP_ERROR_CODES.MOUNT_NOT_FOUND,
    );

    await controller.close();
    await peerAgent.close();
    await coordinator.close();
    await extServer.close();
  });
});
