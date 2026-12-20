#!/usr/bin/env node
/**
 * Runs `node --test` and sends the result to a lighthouse server as one build (ROADMAP C37).
 *
 *   node scripts/lighthouse-test.mjs [--job NAME] [--cwd DIR] -- <node arguments, including --test>
 *
 * With LIGHTHOUSE_INGEST_URL unset it runs `node <arguments>` and nothing else: same output, same exit
 * code. With it set (e.g. http://localhost:3001), it adds a JUnit reporter beside the spec reporter,
 * then POSTs the JUnit file to `<url>/ingest/build` as job NAME (default: the git top-level folder's
 * name), a unique buildId and the commit under test. The send never changes the exit code: a server
 * that is down or refuses the build costs one warning line on stderr.
 *
 * The commit: HEAD for a clean tree. For a dirty tree, HEAD plus a hash of `git diff HEAD` and of the
 * untracked files that are not ignored (ROADMAP C54), because the persistence detector reads "this test
 * passed on this commit" as flakiness — two runs over different uncommitted edits must not share a commit.
 *
 * On Windows, when sending, a PATH without `sh` gets Git's usr\bin put first, as Git Bash has it (ROADMAP
 * C44): a test that starts `sh` passed from Git Bash and failed from PowerShell, and the lighthouse
 * announced the shell as a regression. First, not last: a script run by that sh (nvm's `npm`) starts
 * `bash`, and with Git's folder last it is WSL's System32\bash.exe. Not sending changes nothing.
 *
 * No dependencies: it runs from another project's folder with --cwd as well.
 */

import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, mkdtempSync, readFileSync, readlinkSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve, win32 } from "node:path";
import { fileURLToPath } from "node:url";

const SEND_TIMEOUT_MS = 5000;

/**
 * An untracked file up to this many bytes goes into the dirty hash with its content. A larger one is stood
 * in for by its size and modification time, so nothing huge is read into memory: an edit that keeps both
 * goes unseen, and touching the file alone changes the hash.
 */
export const UNTRACKED_CONTENT_CAP = 1024 * 1024;

function warn(msg) {
  process.stderr.write(`[lighthouse] ${msg}\n`);
}

function parseArgs(argv) {
  const sep = argv.indexOf("--");
  if (sep < 0) throw new Error("usage: lighthouse-test.mjs [--job NAME] [--cwd DIR] -- <node arguments, including --test>");
  const own = argv.slice(0, sep);
  const nodeArgs = argv.slice(sep + 1);
  let job;
  let cwd = process.cwd();
  for (let i = 0; i < own.length; i++) {
    if (own[i] === "--job" && own[i + 1] !== undefined) job = own[++i];
    else if (own[i] === "--cwd" && own[i + 1] !== undefined) cwd = resolve(own[++i]);
    else throw new Error(`unknown argument ${own[i]}`);
  }
  return { job, cwd, nodeArgs };
}

function git(cwd, args) {
  const r = spawnSync("git", args, { cwd, encoding: "buffer", maxBuffer: 256 * 1024 * 1024 });
  return r.status === 0 ? r.stdout : undefined;
}

export function formatCommit(head, diff, untracked = []) {
  if (!head) return undefined;
  // Fail closed when `git diff` fails: mistaking an unreadable diff for a clean HEAD would
  // attribute dirty-tree passes to HEAD and let PersistenceDetector suppress real regressions.
  if (diff === undefined) return undefined;
  let hash = diff.length === 0 ? undefined : createHash("sha1").update(diff);
  for (const chunk of untracked) (hash ??= createHash("sha1")).update(chunk);
  return hash ? `${head}+dirty.${hash.digest("hex").slice(0, 12)}` : head;
}

/**
 * The hash input of the untracked files `git ls-files -z` named under `top`, in path order, read one at a
 * time. Throws when one cannot be read. A symlink stands for its target, as git stores it; anything else
 * that is not a file (git names a nested repository as one folder) for its path only.
 */
function* untrackedChunks(top, listed, readFile) {
  const names = listed.toString("utf-8").split("\0").filter((n) => n !== "").sort();
  for (const name of names) {
    const path = join(top, name);
    const st = lstatSync(path);
    let kind = "other";
    let body = "";
    if (st.isSymbolicLink()) [kind, body] = ["link", readlinkSync(path)];
    else if (st.isFile() && st.size > UNTRACKED_CONTENT_CAP) [kind, body] = ["large", `${st.size} ${st.mtimeMs}`];
    else if (st.isFile()) [kind, body] = ["file", readFile(path)];
    const bytes = Buffer.from(body);
    // No path holds a NUL and the length is given, so one file's bytes cannot pass for the next record.
    yield Buffer.from(`\0untracked\0${name}\0${kind}\0${bytes.length}\0`);
    yield bytes;
  }
}

/** `runGit` and `readFile` are replaced by the tests, to make a git call or a read fail. */
export function commitUnderTest(cwd, { runGit = git, readFile = readFileSync } = {}) {
  const head = runGit(cwd, ["rev-parse", "HEAD"])?.toString("utf-8").trim();
  if (!head) return undefined;
  const diff = runGit(cwd, ["diff", "HEAD", "--binary"]);
  // From the top: `ls-files --others` lists only what is under the folder it runs in.
  const top = runGit(cwd, ["rev-parse", "--show-toplevel"])?.toString("utf-8").trim();
  if (!top) return undefined;
  const listed = runGit(top, ["ls-files", "--others", "--exclude-standard", "-z"]);
  if (listed === undefined) return undefined;
  try {
    return formatCommit(head, diff, untrackedChunks(top, listed, readFile));
  } catch {
    return undefined;
  }
}

function defaultJob(cwd) {
  const top = git(cwd, ["rev-parse", "--show-toplevel"])?.toString("utf-8").trim();
  return basename(top || cwd);
}

function isFile(path) {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/**
 * The environment to run the tests in (ROADMAP C44). On Windows with no sh.exe on PATH, puts Git's
 * usr\bin (three levels up from `git --exec-path`) first when it holds sh.exe. `added` names the folder;
 * `missing` says sh is still not there. Neither is set when nothing needed doing.
 */
export function withSh(env, platform, fileExists, gitExecPath) {
  if (platform !== "win32") return { env };
  const key = Object.keys(env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
  const dirs = (env[key] ?? "").split(";").filter((d) => d !== "");
  if (dirs.some((d) => fileExists(win32.join(d, "sh.exe")))) return { env };
  const execPath = gitExecPath();
  if (execPath) {
    const bin = win32.join(win32.resolve(execPath, "..", "..", ".."), "usr", "bin");
    if (fileExists(win32.join(bin, "sh.exe"))) return { env: { ...env, [key]: [bin, ...dirs].join(";") }, added: bin };
  }
  return { env, missing: true };
}

function run(cwd, args, env = process.env) {
  return new Promise((done) => {
    const child = spawn(process.execPath, args, { cwd, stdio: "inherit", env });
    // Ctrl+C reaches the child too; stay alive to forward its exit code, and remember
    // the interrupt (on Windows, Ctrl+C exits the child with 0xC000013A and signal=null).
    let interrupted = false;
    const onSigint = () => { interrupted = true; };
    process.on("SIGINT", onSigint);
    child.on("error", (err) => {
      process.off("SIGINT", onSigint);
      warn(`could not start node: ${err.message}`);
      done({ code: 1, signal: null });
    });
    child.on("exit", (code, signal) => {
      process.off("SIGINT", onSigint);
      const ctrlC = interrupted || code === 0xc000013a || code === -1073741510 || code === 130;
      const abortedBy = signal ?? (ctrlC ? "SIGINT" : null);
      done({ code: code ?? (signal ? 1 : 0), signal: abortedBy });
    });
  });
}

async function send(url, xml, meta) {
  const q = new URLSearchParams({
    job: meta.job,
    buildId: meta.buildId,
    startedMs: String(meta.startedMs),
    finishedMs: String(meta.finishedMs),
    ...(meta.commit ? { commit: meta.commit } : {}),
  });
  const res = await fetch(`${url.replace(/\/+$/, "")}/ingest/build?${q}`, {
    method: "POST",
    headers: { "content-type": "application/xml" },
    body: xml,
    signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 300)}`);
  return JSON.parse(text);
}

async function main() {
  let parsed;
  try {
    parsed = parseArgs(process.argv.slice(2));
  } catch (err) {
    warn(err.message);
    return 2;
  }
  const { cwd, nodeArgs } = parsed;
  const url = process.env.LIGHTHOUSE_INGEST_URL?.trim();
  if (!url) return (await run(cwd, nodeArgs)).code;

  const testAt = nodeArgs.indexOf("--test");
  if (testAt < 0 || nodeArgs.some((a) => a.startsWith("--test-reporter"))) {
    warn("not sending: the arguments need --test and no --test-reporter of their own");
    return (await run(cwd, nodeArgs)).code;
  }
  const dir = mkdtempSync(join(tmpdir(), "lighthouse-test-"));
  const junitPath = join(dir, "junit.xml");
  const args = [
    ...nodeArgs.slice(0, testAt + 1),
    "--test-reporter=spec",
    "--test-reporter-destination=stdout",
    "--test-reporter=junit",
    `--test-reporter-destination=${junitPath}`,
    ...nodeArgs.slice(testAt + 1),
  ];
  const job = parsed.job ?? defaultJob(cwd);
  const commit = commitUnderTest(cwd);
  const sh = withSh(process.env, process.platform, isFile, () => git(cwd, ["--exec-path"])?.toString("utf-8").trim());
  if (sh.added) warn(`sh was not on PATH: put ${sh.added} first for this run, as Git Bash has it`);
  if (sh.missing) warn("sh is not on PATH and Git's was not found: tests that start sh will fail");
  const startedMs = Date.now();
  const { code, signal } = await run(cwd, args, sh.env);
  const finishedMs = Date.now();
  try {
    if (signal !== null) {
      warn(`not sent: test run terminated by ${signal}`);
      return code;
    }
    let xml;
    try {
      xml = readFileSync(junitPath, "utf-8");
    } catch {
      warn("not sent: the test run wrote no JUnit file");
      return code;
    }
    if (xml.trim() === "") {
      warn("not sent: the JUnit file is empty");
      return code;
    }
    const buildId = `${startedMs}-${process.pid}`;
    try {
      const r = await send(url, xml, { job, buildId, commit, startedMs, finishedMs });
      const said = r.announcements?.length ? `, ${r.announcements.length} persistence announcement(s)` : "";
      warn(`sent ${job} build ${buildId}: ${r.events} results, ${r.failed} failed${said}`);
    } catch (err) {
      warn(`not sent to ${url}: ${err instanceof Error ? err.message : String(err)}`);
    }
    return code;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const isMain =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
if (isMain) {
  process.exitCode = await main();
}
