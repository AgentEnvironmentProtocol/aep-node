import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  AEP_ERROR_CODES,
  AepError,
  synthesizeRenderMinimal,
  type BodyChild,
} from "aep-node";
import { AepClient } from "aep-node/client";
import { AepServer } from "aep-node/server";
import { createMemoryTransportPair } from "aep-node/transport";

describe("aep-stream, aep-render, and aep-terminal", () => {
  it("supports channel.configure live adaptation and rejects out-of-range parameters", async () => {
    const configHistory: unknown[] = [];
    const server = new AepServer({
      profile: "aep-full",
      body: [
        {
          id: "av",
          kind: "ou",
          children: [
            {
              id: "mic",
              kind: "channel",
              mediaType: "audio/opus",
              direction: "sense",
              deliveryMode: "stream",
            },
            {
              id: "cam",
              kind: "channel",
              mediaType: "video/h264",
              direction: "sense",
              deliveryMode: "stream",
            },
          ],
        },
      ],
    });

    server.registerChannel("/av/mic", {
      onConfigure(params) {
        configHistory.push(params);
        const applied: Record<string, number | boolean> = {};
        if (params.volume !== undefined) applied["volume"] = params.volume;
        if (params.muted !== undefined) applied["muted"] = params.muted;
        return applied;
      },
    });

    const [ct, st] = createMemoryTransportPair();
    server.accept(st);
    const client = await AepClient.connect(ct);

    const sub = await client.openChannel({ path: "/av/mic" });
    const cfgRes = await sub.configure({ volume: 0.35, muted: false });
    assert.equal(cfgRes.applied.volume, 0.35);
    assert.equal(cfgRes.applied.muted, false);
    assert.equal(configHistory.length, 1);

    // Volume outside 0..1 fails with INVALID_PARAMS
    await assert.rejects(
      () => sub.configure({ volume: 1.5 }),
      (err: unknown) => err instanceof AepError && err.code === AEP_ERROR_CODES.INVALID_PARAMS,
    );

    await sub.close();
    await client.close();
    await server.close();
  });

  it("supports aep-render universal views, layout/appearance tokens, crop/resize, and render.hitTest", async () => {
    const uiBody: BodyChild[] = [
      {
        id: "app",
        kind: "interface",
        type: "ui/window",
        properties: {
          title: "Inspector",
          bounds: { x: 0, y: 0, width: 800, height: 600, coordSpace: "pixel" },
          layout: { display: "flex", flow: "vertical", gap: 8, padding: 12 },
        },
        children: [
          {
            id: "save-btn",
            kind: "control",
            type: "control/button",
            properties: {
              label: "Save Changes",
              bounds: { x: 20, y: 120, width: 160, height: 40, coordSpace: "pixel" },
              appearance: {
                foreground: "#ffffff",
                background: "#2563eb",
                fontSize: 6, // deliberately tiny to verify anti-spoofing minimum clamp
                variant: "primary",
              },
            },
          },
        ],
      },
    ];

    const dbNode: BodyChild = {
      id: "db-tree",
      kind: "database",
      type: "db/keyval",
      locality: "logical",
      children: [{ id: "cfg", kind: "data", type: "data/record", state: { value: "feature=on" } }],
    };

    // 1. Direct synthesizeRenderMinimal with anti-spoofing font clamp, crop/resize, and universalViews on DB
    const directSvg = synthesizeRenderMinimal(
      uiBody[0]!,
      "/app",
      {
        fidelity: "minimal",
        format: "image/svg+xml",
        annotatePaths: true,
        crop: { x: 0, y: 0, width: 400, height: 300, coordSpace: "pixel" },
        resize: { width: 200, height: 150, fit: "contain" },
      },
      { universalViews: true },
    );
    assert.equal(directSvg.fidelity, "minimal");
    assert.equal(directSvg.mediaType, "image/svg+xml");
    assert.deepEqual(directSvg.dimensions, { width: 200, height: 150 });
    const svgText = String(directSvg.data);
    assert.ok(svgText.includes('font-size="11"')); // floored to >= 11px

    const dbSvg = synthesizeRenderMinimal(
      dbNode,
      "/db-tree",
      { fidelity: "minimal", format: "image/svg+xml" },
      { universalViews: true },
    );
    const dbSvgText = String(dbSvg.data);
    assert.ok(dbSvgText.includes("db-tree (db/keyval)"));
    assert.ok(dbSvgText.includes("cfg (data/record)"));

    // 2. Server render.hitTest and quality validation
    const server = new AepServer({
      profile: "aep-full",
      body: uiBody,
    });
    const [ct, st] = createMemoryTransportPair();
    server.accept(st);
    const client = await AepClient.connect(ct);

    const hitSave = await client.hitTest({ path: "/app", x: 50, y: 135 });
    assert.equal(hitSave.path, "/app/save-btn");

    await assert.rejects(
      () => client.render({ path: "/app", settings: { fidelity: "minimal", quality: 105 } }),
      (err: unknown) => err instanceof AepError && err.code === AEP_ERROR_CODES.INVALID_PARAMS,
    );

    await client.close();
    await server.close();
  });

  it("supports aep-terminal command blocks, screen views, and TERMINAL_EXITED", async () => {
    const termServer = new AepServer({
      profile: "aep-interactive",
      body: [
        {
          id: "shell",
          kind: "interface",
          type: "term/session",
          properties: { shell: "bash", cols: 120, rows: 40 },
          state: { status: "running", cwd: "/workspace" },
          methods: [
            { name: "exec", sideEffects: "write" },
            { name: "sendInput", sideEffects: "write" },
            { name: "resize", sideEffects: "write" },
          ],
          children: [
            {
              id: "pty-out",
              kind: "channel",
              mediaType: "text/plain",
              direction: "sense",
              deliveryMode: "stream",
            },
            {
              id: "screen",
              kind: "view",
              type: "term/screen",
              state: { channelRef: "/shell/pty-out", value: "$ " },
            },
            {
              id: "blocks",
              kind: "data",
              type: "data/list",
              children: [
                {
                  id: "cmd-1",
                  kind: "data",
                  type: "term/command-block",
                  properties: { command: "git status", exitCode: 0 },
                  state: { value: "nothing to commit, working tree clean" },
                },
              ],
            },
          ],
        },
      ],
    });

    termServer.registerMethod("/shell", "exec", async (params, ctx) => {
      const cmd = (params as { command: string }).command;
      if (cmd === "exit") {
        await ctx.updateNode("/shell", (prev) => ({
          ...prev,
          state: { ...(prev.state ?? {}), status: "exited", exitCode: 0 },
        }));
      }
      return { executed: cmd };
    });

    const [ct, st] = createMemoryTransportPair();
    termServer.accept(st);
    const client = await AepClient.connect(ct);

    const execOk = await client.invoke<{ executed: string }>("/shell", "exec", {
      command: "exit",
    });
    assert.equal(execOk.result.executed, "exit");

    // Once term/session state.status === "exited", exec/sendInput fail with TERMINAL_EXITED
    await assert.rejects(
      () => client.invoke("/shell", "exec", { command: "ls" }),
      (err: unknown) => err instanceof AepError && err.code === AEP_ERROR_CODES.TERMINAL_EXITED,
    );

    await client.close();
    await termServer.close();
  });
});
