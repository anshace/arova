// Synthetic HTTPS issuer and real built Next OIDC route acceptance. No external services.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { createServer as httpsServer, get as httpsGet } from "node:https";
import { createServer as tcpServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import pg from "pg";
import { fixtureCipherKey } from "./native-ingress-smoke.mjs";

const certPath = "/run/arova-oidc-fixture/cert.pem";
const keyPath = "/run/arova-oidc-fixture/key.pem";
const clientId = "synthetic-arova-client";
const clientSecret = "synthetic-arova-secret";
const ownerEmail = "owner@example.invalid";
const memberEmail = "member@example.invalid";
const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");
const challenge = verifier => createHash("sha256").update(verifier, "ascii").digest("base64url");

test("configured loopback HTTPS OIDC against built app and disposable PostgreSQL", { timeout: 90_000 }, async t => {
  const address = new URL(process.env.AROVA_OIDC_ACCEPTANCE_DATABASE_URL ?? "postgresql://invalid");
  assert.equal(address.protocol, "postgresql:");
  assert.ok(["db", "127.0.0.1"].includes(address.hostname));
  assert.equal(address.username, "arova");
  assert.equal(address.password, "arova_smoke_fixture");
  assert.equal(address.pathname, "/arova_oidc_acceptance");
  assert.equal(address.search, "");
  assert.equal(address.hash, "");
  assert.ok(existsSync(".next/BUILD_ID"));
  for (const name of [".env", ".env.local", ".env.production", ".env.production.local"]) assert.ok(!existsSync(name));
  const pool = new pg.Pool({ connectionString: address.href, max: 1, connectionTimeoutMillis: 5000, statement_timeout: 9000 });
  t.after(() => pool.end());
  const rows = async (sql, params) => (await pool.query(sql, params)).rows;
  assert.deepEqual(await rows("select count(*)::int as tables from pg_tables where schemaname='public'"), [{ tables: 0 }]);
  const migrations = (await readdir("drizzle")).filter(file => /^\d{4}_.+\.sql$/.test(file)).sort();
  assert.ok(migrations.length > 1);
  await pool.query("BEGIN;\n" + (await Promise.all(migrations.map(file => readFile("drizzle/" + file, "utf8")))).join("\n") + "\nCOMMIT;");

  const socket = tcpServer();
  socket.listen(0, "127.0.0.1");
  await once(socket, "listening");
  const port = socket.address().port;
  await new Promise((resolve, reject) => socket.close(err => err ? reject(err) : resolve()));
  const base = "http://localhost:" + port;
  const callback = base + "/api/auth/callback";
  const cert = await readFile(certPath), key = await readFile(keyPath);
  const keys = ["old", "new"].map(kid => ({ kid, ...generateKeyPairSync("rsa", { modulusLength: 2048 }) }));
  let published = [keys[0]], signing = keys[0], issuer, exchanges = 0, pkceRefusals = 0;
  let person = "owner", fault = "";
  const codes = new Map();
  const idp = httpsServer({ cert, key }, (req, res) => {
    const url = new URL(req.url, issuer);
    const params = url.searchParams;
    const json = (status, data) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(data)); };
    const refuse = () => json(400, { error: "invalid_grant", error_description: "Synthetic grant refused" });
    if (req.method === "GET" && url.pathname === "/.well-known/openid-configuration") return json(200, {
      issuer, authorization_endpoint: issuer + "/authorize", token_endpoint: issuer + "/token", jwks_uri: issuer + "/jwks",
    });
    if (req.method === "GET" && url.pathname === "/jwks") return json(200, {
      keys: published.map(k => ({ ...k.publicKey.export({ format: "jwk" }), kid: k.kid, alg: "RS256", use: "sig" })),
    });
    if (req.method === "GET" && url.pathname === "/authorize") {
      if (params.get("client_id") !== clientId || params.get("redirect_uri") !== callback ||
          params.get("response_type") !== "code" || params.get("code_challenge_method") !== "S256" ||
          !/^[A-Za-z0-9_-]{43}$/.test(params.get("code_challenge") ?? "") ||
          !params.get("state") || !params.get("nonce") || !params.get("scope")?.split(" ").includes("openid")) return refuse();
      const code = randomBytes(24).toString("base64url");
      codes.set(code, { challenge: params.get("code_challenge"), nonce: params.get("nonce"), person, fault, signing });
      const redirect = new URL(callback);
      redirect.searchParams.set("code", code);
      redirect.searchParams.set("state", params.get("state"));
      res.writeHead(302, { location: redirect.href }); return res.end();
    }
    if (req.method === "POST" && url.pathname === "/token") {
      let body = "";
      req.on("data", chunk => { body += chunk; if (body.length > 16384) req.destroy(); });
      req.on("end", () => {
        exchanges++;
        const form = new URLSearchParams(body), code = form.get("code"), grant = codes.get(code);
        codes.delete(code); // Codes are single-use, even on a failed exchange.
        if (!grant || form.get("grant_type") !== "authorization_code" ||
            form.get("client_id") !== clientId || form.get("client_secret") !== clientSecret ||
            form.get("redirect_uri") !== callback) return refuse();
        const verifier = form.get("code_verifier") ?? "";
        if (!/^[A-Za-z0-9_-]{43,128}$/.test(verifier) || challenge(verifier) !== grant.challenge) {
          pkceRefusals++; return refuse();
        }
        const now = Math.floor(Date.now() / 1000);
        const claims = { iss: issuer, aud: clientId, sub: grant.person,
          email: grant.person === "owner" ? ownerEmail : memberEmail, email_verified: true,
          name: "Synthetic " + grant.person, nonce: grant.fault === "nonce" ? "wrong-nonce" : grant.nonce,
          iat: now, exp: grant.fault === "expired" ? now - 1 : now + 120 };
        const input = encode({ alg: "RS256", typ: "JWT", kid: grant.signing.kid }) + "." + encode(claims);
        const token = input + "." + sign("RSA-SHA256", Buffer.from(input), grant.signing.privateKey).toString("base64url");
        return json(200, { id_token: token, access_token: "synthetic-unused", token_type: "Bearer" });
      });
      return;
    }
    return json(404, { error: "not_found" });
  });
  idp.listen(0, "127.0.0.1");
  await once(idp, "listening");
  issuer = "https://127.0.0.1:" + idp.address().port;
  t.after(() => new Promise(resolve => idp.close(resolve)));

  const app = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", String(port)], {
    env: { PATH: process.env.PATH, NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1", SCHEDULER_WORKER: "off",
      DATABASE_URL: address.href, REQUIRE_SIGNIN: "1", CREDENTIAL_ENCRYPTION_KEY: fixtureCipherKey,
      AUTH_PROVIDERS: "fixture", FIXTURE_ISSUER: issuer, FIXTURE_CLIENT_ID: clientId, FIXTURE_CLIENT_SECRET: clientSecret,
      AUTH_BOOTSTRAP_OWNER_EMAIL: ownerEmail, AUTH_ALLOWED_SIGNIN_EMAILS: memberEmail, NODE_EXTRA_CA_CERTS: certPath },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const exit = once(app, "exit");
  t.after(async () => {
    if (app.exitCode !== null || app.signalCode !== null) return;
    app.kill("SIGTERM");
    const kill = setTimeout(() => app.kill("SIGKILL"), 3000).unref();
    try { await exit; } finally { clearTimeout(kill); }
  });
  let ready = false, output = "";
  for (const pipe of [app.stdout, app.stderr]) pipe.on("data", chunk => { output = (output + chunk).slice(-2000); });
  for (let i = 0; i < 120; i++) {
    if (app.exitCode !== null || app.signalCode !== null) assert.fail(output);
    try { if ((await fetch(base + "/api/ready", { signal: AbortSignal.timeout(1000) })).ok) { ready = true; break; } } catch {}
    await delay(100);
  }
  assert.ok(ready, "built fixture readiness: " + output);

  function jar() {
    const cookies = new Map();
    return { cookies, async request(path, options = {}) {
      assert.ok(path.startsWith(base + "/"), "refusing nonlocal app URL");
      const headers = { origin: base, ...options.headers, cookie: [...cookies].map(([k, v]) => k + "=" + v).join("; ") };
      const response = await fetch(path, { ...options, headers, redirect: "manual", signal: AbortSignal.timeout(12000) });
      for (const raw of response.headers.getSetCookie()) {
        const pair = raw.split(";")[0], i = pair.indexOf("="), name = pair.slice(0, i), value = pair.slice(i + 1);
        if (!value || /Max-Age=0/i.test(raw)) cookies.delete(name); else cookies.set(name, value);
      }
      return response;
    } };
  }
  const board = jar => jar.request(base + "/api/board");
  async function authorize(url) {
    assert.equal(new URL(url).origin, issuer);
    return new Promise((resolve, reject) => {
      const req = httpsGet(url, { ca: cert, timeout: 5000 }, res => {
        res.resume(); res.once("end", () => {
          try { assert.equal(res.statusCode, 302); assert.equal(new URL(res.headers.location).origin, base); resolve(res.headers.location); }
          catch (e) { reject(e); }
        });
      });
      req.once("error", reject); req.once("timeout", () => req.destroy(new Error("Synthetic issuer timed out")));
    });
  }
  async function flow(browser, who, problem = "") {
    person = who; fault = problem;
    const start = await browser.request(base + "/api/auth/start?provider=fixture");
    assert.equal(start.status, 307);
    const url = new URL(start.headers.get("location"));
    assert.equal(url.origin, issuer);
    assert.ok(start.headers.getSetCookie().some(c => /HttpOnly/i.test(c) && /Secure/i.test(c)));
    if (problem === "pkce") url.searchParams.set("code_challenge", challenge("x".repeat(43)));
    const back = new URL(await authorize(url.href));
    if (problem === "state") back.searchParams.set("state", "wrong-state");
    const result = await browser.request(back.href);
    assert.ok([302, 307].includes(result.status));
    return new URL(result.headers.get("location"));
  }
  const counts = () => rows("select (select count(*)::int from users) as users, (select count(*)::int from sessions) as sessions");
  const owner = jar(), member = jar();
  await t.test("required sign-in and real first owner callback with strict TLS and PKCE", async () => {
    assert.equal((await board(owner)).status, 401);
    assert.equal((await flow(owner, "owner")).href, base + "/");
    assert.ok(owner.cookies.has("arova_session"));
    const response = await board(owner); assert.equal(response.status, 200);
    assert.equal((await response.json()).identity.signedIn.role, "owner");
  });
  await t.test("state, PKCE, nonce and expired signed ID token do not create sessions", async () => {
    const before = await counts();
    for (const problem of ["state", "pkce", "nonce", "expired"]) {
      const fresh = jar(), prior = exchanges;
      const result = await flow(fresh, "member", problem);
      assert.ok(result.searchParams.has("auth"), problem);
      assert.equal(fresh.cookies.has("arova_session"), false, problem);
      assert.equal((await board(fresh)).status, 401);
      assert.equal(exchanges - prior, problem === "state" ? 0 : 1);
    }
    assert.equal(pkceRefusals, 1);
    assert.deepEqual(await counts(), before);
  });
  await t.test("rotated published RSA key succeeds and unpublished key refuses without a session", async () => {
    published = [keys[0], keys[1]]; signing = keys[1];
    assert.equal((await flow(member, "member")).href, base + "/");
    const read = await board(member); assert.equal(read.status, 200);
    assert.equal((await read.json()).identity.signedIn.role, "operator");
    published = [keys[1]]; signing = keys[0];
    const before = await counts(), fresh = jar();
    const rejected = await flow(fresh, "member");
    assert.match(rejected.searchParams.get("auth") ?? "", /No published key/);
    assert.equal(fresh.cookies.has("arova_session"), false);
    assert.deepEqual(await counts(), before);
    signing = keys[1];
  });
  await t.test("sign-out invalidates the old server session and removed member cannot re-enroll", async () => {
    const old = member.cookies.get("arova_session");
    assert.ok(old);
    const logout = await member.request(base + "/api/auth/signout", { method: "POST" });
    assert.equal(logout.status, 303);
    const stale = jar(); stale.cookies.set("arova_session", old);
    assert.equal((await board(stale)).status, 401);
    assert.equal((await flow(member, "member")).href, base + "/");
    const ownerRead = await board(owner); assert.equal(ownerRead.status, 200);
    const data = await ownerRead.json();
    const person = data.identity.people.find(p => p.name === "Synthetic member");
    assert.ok(person);
    const remove = await owner.request(base + "/api/board", { method: "POST",
      headers: { "content-type": "application/json", "x-arova-workspace": data.workspace.id },
      body: JSON.stringify({ action: "removePerson", userId: person.id }) });
    assert.equal(remove.status, 200);
    assert.equal((await board(member)).status, 401);
    const fresh = jar();
    assert.match((await flow(fresh, "member")).searchParams.get("auth") ?? "", /access.*removed/i);
    assert.equal(fresh.cookies.has("arova_session"), false);
  });
});
