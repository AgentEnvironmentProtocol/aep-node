# aep-node

Node.js / TypeScript implementation of the **Agent Environment Protocol (AEP)** (`0.2.0-beta.0`), providing:

- **Core Protocol Model, Suite Profiles & Validation** (`.`) — Formal EBNF tree node types across all 14 `NodeKind`s (`ou`, `interface`, `api`, `endpoint`, `database`, `data`, `object`, `structure`, `component`, `document`, `view`, `editable`, `control`, `channel`), `locality` (`physical` | `logical`), slash-delimited MIME `TypeTag`s (`main/sub[+suffix]`), canonical `Path` addressing, static/semantic invariant validators (including `ViewState` and `data/table` invariants), SemVer protocol version negotiation & adaptation (`negotiateProtocolVersion`, `ProtocolVersionAdapter`, `createLegacyVersionAliasAdapter`), all 11 protocol descriptors (`aep-core`, `aep-mesh`, `aep-stream`, `aep-ui`, `aep-render`, `aep-terminal`, `aep-storage`, `aep-db`, `aep-script`, `aep-identity`, `aep-access`) and 5 suite profiles (`aep-minimal`, `aep-headless`, `aep-interactive`, `aep-browser`, `aep-full`), composable `tree.query` / `FilterExpr` / `SortSpec` filtering, client-side `renderMinimal` / `aep-render` layout synthesis & hit testing (`synthesizeRenderMinimal`, `hitTestLayout`), and `aep.config.json` (`schemaVersion: "0.2"`) manifest loading, validation, and secret interpolation.
- **Server Runtime** (`aep-node/server`) — `AepServer` with suite protocol negotiation, bidirectional server→client requests (`approval.request`, `downstreamExport` reverse `node.invoke`/`channel.open`), dynamic pull & push mounting (`tree.mount`, `tree.unmount`, `tree.listMounts`, `tree.siblings`, `peer.connect`), DAG `priorNodes` cycle checks & `aep.origin` diamond aliasing, session lifecycle (`session.authenticate` with `delegation` tokens, `session.resume` with `seq` replay, `session.acquireLease` / `releaseLease`, `session.elevate` / `dropElevation`), `aep-stream` (`channel.configure`), `aep-storage` (`data.getBinary` byte ranges & `data.putBinary`), `aep-render` (`render.hitTest`), `aep-terminal` (`TERMINAL_EXITED`), `aep-script` (`ScriptRuntimeManager` sandboxed JS VM + WebAssembly execution and dynamic `script.defineMethod`), `aep-identity` (`IdentityManager`, Ed25519 keypairs, monotonic delegation chain attenuation, channel binding), and `aep-access` (`AccessControlManager` PEP/PDP, `external-hook` fail-closed resolver, `approval.request`/`approval.resolve`).
- **Client Runtime** (`aep-node/client`) — `AepClient` with suite protocol negotiation, bidirectional `downstreamExport` provider and `approval.request` / `script.exec` guardrails, optional live `syncTree` mirroring, all sub-protocol RPC helpers (`mount`, `unmount`, `listMounts`, `listSiblings`, `peerConnect`, `putBinary`, `configureChannel`, `hitTest`, `resolveApproval`, `execScript`, `defineScriptMethod`, `whoami`, `delegateIdentity`, `revokeIdentity`, `checkAccess`, `getAccessPolicy`, `setAccessPolicy`, `patchAccessRules`), local `renderMinimal` synthesis, `ClientChannelSubscription`, and `AepCompositeClient` for multi-server composition.
- **Transport & Codec Layer** (`aep-node/transport`) — Pluggable `Codec` and `Transport` / `TransportServer` interfaces with built-in In-Memory (`MemoryTransport`, `MemoryTransportHub`), Node Stream / IPC (`StreamTransport`, `NetStreamServer`, `connectNetStream`), and RFC 6455 WebSocket (`WebSocketTransport`, `WebSocketTransportServer`, `connectWebSocket` with `aep.v1` subprotocol negotiation) bindings.

## Scripts

```bash
npm run build
npm run typecheck
npm test
```

## Quick Example

```ts
import { AepServer } from "aep-node/server";
import { AepClient } from "aep-node/client";
import { createMemoryTransportPair } from "aep-node/transport";

const server = new AepServer({
  profile: "aep-interactive",
  body: [
    {
      id: "workstation",
      kind: "ou",
      type: "desktop/host",
      locality: "physical",
      children: [
        {
          id: "main",
          kind: "interface",
          type: "ui/window",
          children: [
            {
              id: "hello",
              kind: "view",
              type: "view/text",
              properties: {
                mediaType: "text/plain",
                temporalMode: "static",
              },
              state: {
                value: "Hello AEP",
              },
            },
          ],
        },
      ],
    },
  ],
});

const [clientTransport, serverTransport] = createMemoryTransportPair();
server.accept(serverTransport);

const client = await AepClient.connect(clientTransport);
const { node } = await client.getTree({ path: "/" });
console.log(node);
await client.close();
await server.close();
```
