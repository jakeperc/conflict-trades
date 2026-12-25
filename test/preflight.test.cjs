// Preflight in .claude/scripts/ai-trader.js: before the daily run commits anything it must catch up
// with GitHub. Behind only: fast-forward. Diverged: stop and change nothing. Unreachable: carry on
// locally with a warning. Each test builds a throwaway "GitHub" repo and a clone of it, copies the
// real ai-trader.js in, stubs lib/trader so no trading code runs, and runs `ai-trader.js run`.
// Nothing is pushed and no network is used.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync, spawnSync } = require("child_process");

const SCRIPT = path.join(__dirname, "..", ".claude", "scripts", "ai-trader.js");
const ID = ["-c", "user.name=preflight-test", "-c", "user.email=", "-c", "commit.gpgsign=false"];

const git = (cwd, ...args) => execFileSync("git", [...ID, ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

const STUB = `module.exports = {
  newYorkDate: () => "2026-01-03",
  loadState: () => ({}),
  isUsMarketDay: () => false,
  holidayTableWarning: () => null,
  runCycle: async () => ({ skipped: true, reason: "stub" }),
};
`;

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ct-preflight-"));
  // Pin CommonJS: a package.json with "type": "module" further up the temp path would otherwise apply.
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ type: "commonjs" }));
  const origin = path.join(root, "origin");
  fs.mkdirSync(path.join(origin, ".claude", "scripts"), { recursive: true });
  fs.mkdirSync(path.join(origin, "lib"), { recursive: true });
  fs.copyFileSync(SCRIPT, path.join(origin, ".claude", "scripts", "ai-trader.js"));
  fs.writeFileSync(path.join(origin, "lib", "trader.js"), STUB);
  fs.writeFileSync(path.join(origin, "notes.txt"), "start\n");
  git(origin, "init", "-q", "-b", "master");
  git(origin, "add", "-A");
  git(origin, "commit", "-q", "-m", "start");
  const local = path.join(root, "local");
  execFileSync("git", ["clone", "-q", origin, local], { stdio: "ignore" });
  return { root, origin, local };
}

function commit(repo, file, text) {
  fs.writeFileSync(path.join(repo, file), text);
  git(repo, "add", file);
  git(repo, "commit", "-q", "-m", `edit ${file}`);
}

function run(local) {
  return spawnSync(process.execPath, [path.join(local, ".claude", "scripts", "ai-trader.js"), "run"], {
    cwd: local,
    encoding: "utf8",
  });
}

const counts = (local) => git(local, "rev-list", "--left-right", "--count", "master...origin/master");

test("up to date: runs with no preflight notes", (t) => {
  const { root, local } = setup();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const r = run(local);
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stderr, /Preflight/);
  assert.deepEqual(JSON.parse(r.stdout), { skipped: true, reason: "stub" });
});

test("behind GitHub only: fast-forwards before running and says so", (t) => {
  const { root, origin, local } = setup();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  commit(origin, "notes.txt", "merged on github.com\n");
  commit(origin, "notes.txt", "and again\n");
  const r = run(local);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /fast-forwarded master by 2 commit\(s\)/);
  assert.equal(counts(local), "0\t0");
  assert.equal(fs.readFileSync(path.join(local, "notes.txt"), "utf8").replace(/\r\n/g, "\n"), "and again\n");
  assert.match(JSON.parse(r.stdout).warnings[0], /fast-forwarded/);
});

test("ahead of GitHub only (yesterday's push failed): runs, keeps the local commits", (t) => {
  const { root, local } = setup();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  commit(local, "notes.txt", "local cycle not yet pushed\n");
  const r = run(local);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(counts(local), "1\t0");
});

test("diverged from GitHub: stops, exits non-zero, changes nothing", (t) => {
  const { root, origin, local } = setup();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  commit(origin, "notes.txt", "merged on github.com\n");
  commit(local, "other.txt", "local cycle\n");
  const head = git(local, "rev-parse", "HEAD");
  const r = run(local);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /diverged from GitHub \(1 local commit\(s\) not on GitHub, 1 on GitHub not here\)/);
  assert.equal(git(local, "rev-parse", "HEAD"), head);
  assert.equal(r.stdout, "");
});

test("GitHub unreachable: runs on the local copy with a warning", (t) => {
  const { root, local } = setup();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  git(local, "remote", "set-url", "origin", path.join(root, "missing"));
  const r = run(local);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /could not reach GitHub/);
  assert.match(JSON.parse(r.stdout).warnings[0], /could not reach GitHub/);
});

test("still refuses a branch other than master before touching the network", (t) => {
  const { root, local } = setup();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  git(local, "switch", "-q", "-c", "work");
  const r = run(local);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /on branch \\"work\\", not master/);
});
