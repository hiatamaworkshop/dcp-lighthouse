import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** The sender of ROADMAP C37, run as a user runs it (`server/scripts/lighthouse-test.mjs`). */
const SCRIPT = fileURLToPath(new URL("../scripts/lighthouse-test.mjs", import.meta.url));

function fixture(failing: boolean): { dir: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "lh-sender-"));
  writeFileSync(
    join(dir, "x.test.mjs"),
    `import { it } from "node:test";\nimport assert from "node:assert";\n` +
      `it("passes", () => {});\nit("may fail", () => { assert.equal(1, ${failing ? 2 : 1}); });\n`,
  );
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function runSender(
  dir: string,
  url: string | undefined,
  extraNodeArgs: string[] = [],
  baseEnv: NodeJS.ProcessEnv = process.env,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const env = { ...baseEnv };
  // This file runs under `node --test`, which marks its children; a nested runner that sees the mark reports to it.
  delete env.NODE_TEST_CONTEXT;
  delete env.LIGHTHOUSE_INGEST_URL;
  if (url !== undefined) env.LIGHTHOUSE_INGEST_URL = url;
  return new Promise((done) => {
    const child = spawn(process.execPath, [SCRIPT, "--job", "fixture", "--cwd", dir, "--", ...extraNodeArgs, "--test", "x.test.mjs"], { env });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (c) => (stdout += c));
    child.stderr.on("data", (c) => (stderr += c));
    child.on("exit", (code) => done({ code, stdout, stderr }));
  });
}

async function withReceiver<T>(status: number, fn: (url: string, got: Array<{ url: string; type: string; body: string }>) => Promise<T>): Promise<T> {
  const got: Array<{ url: string; type: string; body: string }> = [];
  const server = createServer((req: IncomingMessage, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      got.push({ url: req.url ?? "", type: String(req.headers["content-type"]), body });
      res.writeHead(status, { "content-type": "application/json" });
      res.end(status === 200 ? JSON.stringify({ accepted: true, events: 2, failed: 1, announcements: [] }) : JSON.stringify({ error: "refused" }));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    return await fn(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, got);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
}

describe("scripts/lighthouse-test.mjs (ROADMAP C37)", () => {
  it("without LIGHTHOUSE_INGEST_URL runs the tests only and keeps their exit code", async () => {
    const f = fixture(true);
    try {
      const r = await runSender(f.dir, undefined);
      assert.equal(r.code, 1);
      assert.doesNotMatch(r.stderr, /\[lighthouse\]/);
    } finally {
      f.cleanup();
    }
  });

  it("sends one JUnit build with job, buildId and times, and keeps a failing run's exit code", async () => {
    const f = fixture(true);
    try {
      await withReceiver(200, async (url, got) => {
        const r = await runSender(f.dir, url);
        assert.equal(r.code, 1);
        assert.match(r.stdout, /may fail/, "the spec reporter still prints to stdout");
        assert.equal(got.length, 1);
        const q = new URL(got[0]!.url, "http://x").searchParams;
        assert.equal(new URL(got[0]!.url, "http://x").pathname, "/ingest/build");
        assert.equal(q.get("job"), "fixture");
        assert.ok(q.get("buildId"));
        assert.ok(Number(q.get("finishedMs")) >= Number(q.get("startedMs")));
        assert.equal(got[0]!.type, "application/xml");
        assert.match(got[0]!.body, /<testcase[^>]*name="may fail"/);
        assert.match(r.stderr, /\[lighthouse\] sent fixture build/);
      });
    } finally {
      f.cleanup();
    }
  });

  it("a refused or unreachable server costs a warning, never the exit code", async () => {
    const f = fixture(false);
    try {
      await withReceiver(409, async (url) => {
        const r = await runSender(f.dir, url);
        assert.equal(r.code, 0);
        assert.match(r.stderr, /not sent to .*HTTP 409/);
      });
      const down = await runSender(f.dir, "http://127.0.0.1:9");
      assert.equal(down.code, 0);
      assert.match(down.stderr, /not sent to http:\/\/127\.0\.0\.1:9/);
    } finally {
      f.cleanup();
    }
  });

  it("formatCommit fails closed (undefined) when git diff is unavailable instead of returning clean HEAD", async () => {
    const { formatCommit } = (await import(new URL("../scripts/lighthouse-test.mjs", import.meta.url).href)) as {
      formatCommit: (head: string | undefined, diff: Buffer | undefined) => string | undefined;
    };
    const head = "0123456789abcdef0123456789abcdef01234567";
    assert.equal(formatCommit(head, Buffer.alloc(0)), head);
    assert.equal(formatCommit(head, undefined), undefined, "unreadable diff must not masquerade as clean HEAD");
    const dirty = formatCommit(head, Buffer.from("diff --git a/x b/x\n"));
    assert.match(dirty ?? "", new RegExp(`^${head}\\+dirty\\.[0-9a-f]{12}$`));
    assert.equal(formatCommit(undefined, Buffer.alloc(0)), undefined);
  });

  it("does not send an interrupted test run (Ctrl+C / signal exit)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lh-sender-abort-"));
    writeFileSync(
      join(dir, "x.test.mjs"),
      `import { it } from "node:test";\nit("passes first", () => {});\nit("aborts", () => { process.exit(0xc000013a); });\n`,
    );
    try {
      await withReceiver(200, async (url, got) => {
        // --test-isolation=none runs the test in the node --test process itself so process.exit simulates Ctrl+C on the runner.
        const r = await runSender(dir, url, ["--test-isolation=none"]);
        assert.notEqual(r.code, 0);
        assert.equal(got.length, 0, "aborted run must not be posted to /ingest/build");
        assert.match(r.stderr, /not sent: test run terminated by SIGINT/);
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

type WithSh = (
  env: Record<string, string | undefined>,
  platform: string,
  fileExists: (path: string) => boolean,
  gitExecPath: () => string | undefined,
) => { env: Record<string, string | undefined>; added?: string; missing?: boolean };

describe("scripts/lighthouse-test.mjs finds sh on Windows (ROADMAP C44)", () => {
  const load = async () =>
    ((await import(new URL("../scripts/lighthouse-test.mjs", import.meta.url).href)) as { withSh: WithSh }).withSh;
  const GIT_EXEC = "C:\\Program Files\\Git\\ucrt64\\libexec\\git-core";
  const GIT_USR_BIN = "C:\\Program Files\\Git\\usr\\bin";
  const has = (...files: string[]) => (p: string) => files.includes(p);

  it("puts Git's usr\\bin first on PATH (kept under its own key) when no sh.exe is on it, so its bash beats WSL's", async () => {
    const withSh = await load();
    const env = { Path: "C:\\Windows\\system32;C:\\Program Files\\Git\\cmd", OTHER: "x" };
    const r = withSh(env, "win32", has(`${GIT_USR_BIN}\\sh.exe`), () => GIT_EXEC);
    assert.equal(r.added, GIT_USR_BIN);
    assert.equal(r.missing, undefined);
    assert.equal(r.env.Path, `${GIT_USR_BIN};C:\\Windows\\system32;C:\\Program Files\\Git\\cmd`);
    assert.equal(r.env.PATH, undefined, "no second PATH key");
    assert.equal(r.env.OTHER, "x");
    assert.equal(env.Path, "C:\\Windows\\system32;C:\\Program Files\\Git\\cmd", "the caller's env is not changed");
  });

  it("leaves PATH alone when sh.exe is already on it, and off Windows", async () => {
    const withSh = await load();
    const env = { PATH: "C:\\tools;C:\\Windows" };
    let asked = 0;
    const r = withSh(env, "win32", has("C:\\tools\\sh.exe", `${GIT_USR_BIN}\\sh.exe`), () => (asked++, GIT_EXEC));
    assert.deepEqual(r, { env });
    assert.equal(asked, 0, "git is not asked when PATH already has sh");
    assert.deepEqual(withSh({ PATH: "/usr/local/bin" }, "linux", () => false, () => undefined), { env: { PATH: "/usr/local/bin" } });
  });

  it("names sh as missing when git is not found or Git has no usr\\bin\\sh.exe", async () => {
    const withSh = await load();
    const env = { PATH: "C:\\Windows" };
    assert.deepEqual(withSh(env, "win32", () => false, () => undefined), { env, missing: true });
    assert.deepEqual(withSh(env, "win32", () => false, () => GIT_EXEC), { env, missing: true });
  });

  it("on this machine: a test that starts sh passes when sent from a PATH without sh, and not sending stays a pass-through", { skip: process.platform !== "win32" }, async () => {
    const key = Object.keys(process.env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
    const noSh = (process.env[key] ?? "").split(";").filter((d) => d !== "" && !existsSync(join(d, "sh.exe"))).join(";");
    const env = { ...process.env, [key]: noSh };
    const dir = mkdtempSync(join(tmpdir(), "lh-sender-sh-"));
    writeFileSync(
      join(dir, "x.test.mjs"),
      `import { it } from "node:test";\nimport assert from "node:assert";\nimport { spawnSync } from "node:child_process";\n` +
        `it("starts sh", () => { assert.equal(spawnSync("sh", ["-c", "exit 0"]).status, 0); });\n`,
    );
    try {
      const plain = await runSender(dir, undefined, [], env);
      assert.equal(plain.code, 1, "without LIGHTHOUSE_INGEST_URL the PATH is not touched, so sh is not found");
      await withReceiver(200, async (url, got) => {
        const r = await runSender(dir, url, [], env);
        assert.equal(r.code, 0);
        assert.match(r.stderr, /\[lighthouse\] sh was not on PATH: put .*usr\\bin first for this run/);
        assert.equal(got.length, 1);
        assert.doesNotMatch(got[0]!.body, /<failure/);
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

type CommitUnderTest = (
  cwd: string,
  ops?: { runGit?: (cwd: string, args: string[]) => Buffer | undefined; readFile?: (path: string) => Buffer },
) => string | undefined;

/** A throwaway repository with one commit; the user's git config (signing, hooks, excludes) is not read. */
function repo(): { dir: string; head: string; git: (...args: string[]) => string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "lh-sender-git-"));
  const env = {
    ...process.env,
    GIT_CONFIG_GLOBAL: join(dir, "no-such-config"),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@example.invalid",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@example.invalid",
  };
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, env, encoding: "utf-8" }).trim();
  git("init", "-q");
  writeFileSync(join(dir, ".gitignore"), "ignored.log\nbuild/\n");
  mkdirSync(join(dir, "sub"));
  writeFileSync(join(dir, "sub", "tracked.txt"), "one\n");
  git("add", ".gitignore", "sub/tracked.txt");
  git("commit", "-q", "-m", "first");
  return { dir, head: git("rev-parse", "HEAD"), git, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

describe("scripts/lighthouse-test.mjs hashes untracked files into the dirty commit (ROADMAP C54)", () => {
  const load = async () =>
    (await import(new URL("../scripts/lighthouse-test.mjs", import.meta.url).href)) as {
      commitUnderTest: CommitUnderTest;
      UNTRACKED_CONTENT_CAP: number;
    };
  const dirtyOf = (head: string) => new RegExp(`^${head}\\+dirty\\.[0-9a-f]{12}$`);

  it("a clean tree is HEAD, and files .gitignore ignores do not make it dirty", async () => {
    const { commitUnderTest } = await load();
    const r = repo();
    try {
      assert.equal(commitUnderTest(r.dir), r.head);
      writeFileSync(join(r.dir, "ignored.log"), "noise\n");
      mkdirSync(join(r.dir, "build"));
      writeFileSync(join(r.dir, "build", "out.js"), "noise\n");
      assert.equal(commitUnderTest(r.dir), r.head);
      assert.equal(commitUnderTest(join(r.dir, "sub")), r.head);
    } finally {
      r.cleanup();
    }
  });

  it("a file not yet added makes the commit dirty, and its content or path changes the hash", async () => {
    const { commitUnderTest } = await load();
    const r = repo();
    try {
      const file = join(r.dir, "new.test.ts");
      writeFileSync(file, "aaa\n");
      const first = commitUnderTest(r.dir) ?? "";
      assert.match(first, dirtyOf(r.head));
      assert.equal(commitUnderTest(r.dir), first, "the same files give the same hash");
      assert.equal(commitUnderTest(join(r.dir, "sub")), first, "a file outside the folder the tests run in counts");

      writeFileSync(file, "bbb\n");
      const edited = commitUnderTest(r.dir) ?? "";
      assert.match(edited, dirtyOf(r.head));
      assert.notEqual(edited, first, "content, at the same size");

      renameSync(file, join(r.dir, "renamed.test.ts"));
      const renamed = commitUnderTest(r.dir) ?? "";
      assert.match(renamed, dirtyOf(r.head));
      assert.notEqual(renamed, edited, "path");

      writeFileSync(join(r.dir, "sub", "tracked.txt"), "two\n");
      assert.notEqual(commitUnderTest(r.dir), renamed, "a tracked edit beside it");
      writeFileSync(join(r.dir, "sub", "tracked.txt"), "one\n");
      rmSync(join(r.dir, "renamed.test.ts"));
      assert.equal(commitUnderTest(r.dir), r.head);
    } finally {
      r.cleanup();
    }
  });

  it("an untracked nested repository counts by its path and does not stop the commit", async () => {
    const { commitUnderTest } = await load();
    const r = repo();
    try {
      r.git("init", "-q", "nested");
      writeFileSync(join(r.dir, "nested", "inside.txt"), "x\n");
      assert.match(commitUnderTest(r.dir) ?? "", dirtyOf(r.head));
    } finally {
      r.cleanup();
    }
  });

  it("a file over the size cap is not read: its size and modification time stand for it", async () => {
    const { commitUnderTest, UNTRACKED_CONTENT_CAP } = await load();
    const r = repo();
    try {
      const file = join(r.dir, "big.dat");
      const at = new Date("2026-01-01T00:00:00Z");
      const read: string[] = [];
      const readFile = (path: string) => (read.push(path), readFileSync(path));
      const commit = (size: number, fill: string, mtime = at) => {
        writeFileSync(file, Buffer.alloc(size, fill));
        utimesSync(file, mtime, mtime);
        return commitUnderTest(r.dir, { readFile }) ?? "";
      };

      const big = commit(UNTRACKED_CONTENT_CAP + 1, "a");
      assert.match(big, dirtyOf(r.head));
      assert.equal(read.length, 0);
      assert.equal(commit(UNTRACKED_CONTENT_CAP + 1, "b"), big, "the content is not part of the hash");
      assert.notEqual(commit(UNTRACKED_CONTENT_CAP + 2, "a"), big, "size");
      assert.notEqual(commit(UNTRACKED_CONTENT_CAP + 1, "a", new Date("2026-01-02T00:00:00Z")), big, "modification time");

      const atCap = commit(UNTRACKED_CONTENT_CAP, "a");
      assert.equal(read.length, 1, "a file at the cap is read");
      assert.notEqual(commit(UNTRACKED_CONTENT_CAP, "b"), atCap);
    } finally {
      r.cleanup();
    }
  });

  it("is undefined when an untracked file cannot be read, a git call fails, or there is no repository", async () => {
    const { commitUnderTest } = await load();
    const r = repo();
    const plain = mkdtempSync(join(tmpdir(), "lh-sender-nogit-"));
    try {
      writeFileSync(join(r.dir, "new.txt"), "x\n");
      const denied = () => {
        throw Object.assign(new Error("denied"), { code: "EACCES" });
      };
      assert.equal(commitUnderTest(r.dir, { readFile: denied }), undefined);
      for (const failing of ["HEAD", "diff", "--show-toplevel", "ls-files"]) {
        const runGit = (cwd: string, args: string[]) =>
          args.includes(failing) && !(failing === "HEAD" && args[0] === "diff") ? undefined : Buffer.from(execFileSync("git", args, { cwd }));
        assert.equal(commitUnderTest(r.dir, { runGit }), undefined, `failing ${failing}`);
      }
      assert.equal(commitUnderTest(plain), undefined);
    } finally {
      r.cleanup();
      rmSync(plain, { recursive: true, force: true });
    }
  });

  it("sends the dirty commit for a test file that was never added", async () => {
    const r = repo();
    try {
      writeFileSync(join(r.dir, "x.test.mjs"), `import { it } from "node:test";\nit("passes", () => {});\n`);
      await withReceiver(200, async (url, got) => {
        const run = await runSender(r.dir, url);
        assert.equal(run.code, 0);
        assert.equal(got.length, 1);
        assert.match(new URL(got[0]!.url, "http://x").searchParams.get("commit") ?? "", dirtyOf(r.head));
      });
    } finally {
      r.cleanup();
    }
  });
});
