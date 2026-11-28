import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  AEP_ERROR_CODES,
  AepError,
  evaluateFilterExpr,
  sortRecords,
  validateBody,
  type BodyChild,
} from "aep-node";
import { AepClient } from "aep-node/client";
import { AepServer } from "aep-node/server";
import { createMemoryTransportPair } from "aep-node/transport";

describe("aep-storage & aep-db: Object Nodes, PutBinary, Database Views, and Queries", () => {
  it("validates ObjectNodes, supports data.putBinary and data.getBinary with path/uid/byte ranges", async () => {
    const store = new Map<string, { data: Uint8Array; mediaType: string }>();
    const body: BodyChild[] = [
      {
        id: "bucket",
        kind: "object",
        type: "storage/bucket",
        locality: "logical",
        children: [
          {
            id: "config",
            uid: "uid-cfg-blob",
            kind: "object",
            type: "object/file",
            properties: { mediaType: "application/json" },
            state: {
              binaryRef: { refId: "blob-cfg", mediaType: "application/json" },
            },
          },
        ],
      },
    ];
    validateBody(body);

    const server = new AepServer({
      profile: "aep-headless",
      body,
      onPutBinary: (params) => {
        store.set(params.path, { data: new Uint8Array(params.data), mediaType: params.mediaType });
        return {
          path: params.path,
          revision: 1,
          writtenBytes: params.data.byteLength,
          reference: {
            refId: params.refId ?? `ref:${params.path}`,
            mediaType: params.mediaType,
            sizeBytes: params.data.byteLength,
          },
        };
      },
    });
    server.registerBinary(
      { refId: "blob-cfg", mediaType: "application/json" },
      new TextEncoder().encode('{"hello":"world"}'),
    );

    const [ct, st] = createMemoryTransportPair();
    server.accept(st);
    const client = await AepClient.connect(ct);

    // Retrieve by uid + byte offset/length
    const slice = await client.getBinary({
      uid: "uid-cfg-blob",
      params: { offset: 2, length: 5 },
    });
    assert.equal(new TextDecoder().decode(slice.data), "hello");

    // Retrieve by path
    const fullByPath = await client.getBinary({ path: "/bucket/config" });
    assert.equal(new TextDecoder().decode(fullByPath.data), '{"hello":"world"}');

    // Write via data.putBinary
    const payload = new TextEncoder().encode("binary-artifact-v1");
    const putRes = await client.putBinary({
      path: "/bucket/artifact.bin",
      mediaType: "application/octet-stream",
      data: payload,
      overwrite: true,
    });
    assert.equal(putRes.path, "/bucket/artifact.bin");
    assert.equal(putRes.reference.sizeBytes, payload.byteLength);
    assert.deepEqual([...(store.get("/bucket/artifact.bin")?.data ?? [])], [...payload]);

    await client.close();
    await server.close();
  });

  it("validates DatabaseNode schemas & ViewState projections, and executes FilterExpr & SortSpec", async () => {
    const dbBody: BodyChild[] = [
      {
        id: "crm",
        kind: "database",
        type: "db/relational",
        locality: "logical",
        children: [
          {
            id: "users",
            kind: "data",
            type: "data/table",
            properties: {
              schema: {
                columns: [
                  { name: "id", type: "number", primaryKey: true },
                  { name: "email", type: "string", nullable: false },
                  { name: "role", type: "string" },
                ],
              },
            },
            state: {
              view: {
                isPartial: true,
                materializedCount: 1,
                totalCount: 150,
              },
            },
            children: [
              { id: "col-id", kind: "data", type: "data/column" },
              {
                id: "row-1",
                kind: "data",
                type: "data/row",
                children: [
                  {
                    id: "c-email",
                    kind: "data",
                    type: "data/cell",
                    state: { value: "alice@example.com" },
                  },
                ],
              },
            ],
          },
        ],
      },
    ];
    validateBody(dbBody);

    // Database cannot hold bounds
    assert.throws(
      () =>
        validateBody([
          {
            id: "bad-db",
            kind: "database",
            type: "db/document",
            properties: { bounds: { x: 0, y: 0, width: 10, height: 10 } },
          },
        ]),
      (err: unknown) => err instanceof AepError && err.code === AEP_ERROR_CODES.INVALID_MESSAGE,
    );

    const server = new AepServer({
      profile: "aep-headless",
      body: dbBody,
    });
    const [ct, st] = createMemoryTransportPair();
    server.accept(st);
    const client = await AepClient.connect(ct);

    const dbQuery = await client.queryTree({
      kinds: ["database"],
      types: ["db/*"],
      locality: "logical",
    });
    assert.equal(dbQuery.totalCount, 1);
    assert.equal(dbQuery.matches[0]?.path, "/crm");

    // evaluateFilterExpr & sortRecords helpers
    const rows = [
      { id: 1, name: "Alice", age: 34, tags: ["admin", "eng"] },
      { id: 2, name: "Bob", age: 22, tags: ["ops"] },
      { id: 3, name: "Charlie", age: 41, tags: ["eng"] },
    ];
    const filtered = rows.filter((r) =>
      evaluateFilterExpr(r, {
        op: "and",
        filters: [
          { field: "age", op: "gte", value: 25 },
          { field: "tags", op: "contains", value: "eng" },
        ],
      }),
    );
    const sorted = sortRecords(filtered, [{ field: "age", dir: "desc" }]);
    assert.deepEqual(
      sorted.map((r) => r.name),
      ["Charlie", "Alice"],
    );

    await client.close();
    await server.close();
  });
});
