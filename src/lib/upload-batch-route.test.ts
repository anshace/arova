import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { mkdtemp, mkdir, writeFile, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { WORKSPACE_CONTEXT_HEADER } from "./workspace-context.ts";

test("upload validates the whole batch, cleans up only its own files on failure, and returns readable refs", async () => {
  const orig = process.cwd(), dir = await mkdtemp(path.join(tmpdir(), "arova-upload-test-"));
  const workspaceId = "synthetic-upload";
  const storeDir = path.join(dir, ".data", "attachments", workspaceId);
  const ids = Array.from({ length: 4 }, (_, i) => "10000000-0000-4000-8000-00000000000" + i);
  const state = { ids: [] as string[] };
  const global = globalThis as typeof globalThis & { __uploadIds?: typeof state };
  global.__uploadIds = state;
  const stub = (s: string) => "data:text/javascript;base64," + Buffer.from(s).toString("base64");
  const hooks = registerHooks({ resolve(specifier, context, next) {
    if (specifier === "@/lib/workspace-access") return { url: stub(`export const authorizeWorkspace=async()=>({ok:true,workspaceId:${JSON.stringify(workspaceId)}})`), shortCircuit: true };
    if (specifier === "node:crypto" && context.parentURL?.endsWith("/api/upload/route.ts")) return { url: stub("export const randomUUID = () => globalThis.__uploadIds.ids.shift()"), shortCircuit: true };
    if (specifier === "next/server") return next("next/server.js", context);
    if (specifier.startsWith("@/")) return { url: new URL(specifier.slice(2) + ".ts", new URL("../", import.meta.url)).href, shortCircuit: true };
    return next(specifier, context);
  } });
  try {
    process.chdir(dir);
    const { NextRequest } = await import("next/server");
    const { POST, GET } = await import("../app/api/upload/route.ts");
    const upload = (...files: File[]) => {
      const form = new FormData(); for (const file of files) form.append("files", file);
      return POST(new NextRequest("http://localhost/api/upload", { method: "POST", body: form,
        headers: { origin: "http://localhost", [WORKSPACE_CONTEXT_HEADER]: workspaceId } }));
    };
    const file = new File(["hello"], "one.txt", { type: "text/plain" });
    await mkdir(storeDir, { recursive: true });
    await writeFile(path.join(storeDir, ids[1]), "preexisting");
    state.ids = [ids[0], ids[2]];
    const invalid = await upload(file, new File(["no"], "bad.txt", { type: "application/octet-stream" }));
    assert.equal(invalid.status, 415);
    assert.deepEqual(await readdir(storeDir), [ids[1]], "no bytes from first valid part of refused batch");
    state.ids = [ids[0], ids[1]];
    const failed = await upload(file, file);
    assert.equal(failed.status, 500);
    assert.deepEqual(await readdir(storeDir), [ids[1]], "exclusive-create conflict rolls back earlier successes");
    assert.equal(await readFile(path.join(storeDir, ids[1]), "utf8"), "preexisting");
    state.ids = [ids[2], ids[3]];
    const ok = await upload(file, file);
    assert.equal(ok.status, 200);
    const refs = (await ok.json()).attachments;
    assert.deepEqual(refs.map((r: { id: string }) => r.id), ids.slice(2));
    const download = await GET(new NextRequest("http://localhost/api/upload?id=" + refs[0].id + "&name=" + refs[0].name));
    assert.equal(download.status, 200);
    assert.equal(await download.text(), "hello");
  } finally {
    hooks.deregister();
    delete global.__uploadIds;
    process.chdir(orig);
    await rm(dir, { recursive: true, force: true });
  }
});
