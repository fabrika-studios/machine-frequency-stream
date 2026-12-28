// Buffer posting against a stand-in for Buffer (no network): node --test social/
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const dir = await mkdtemp(path.join(tmpdir(), "mf-buffer-"));
Object.assign(process.env, { BUFFER_API_KEY: "test", BUFFER_FAST: "1", MF_LEDGER: path.join(dir, "posted.json"), MF_SCHEDULE: path.join(dir, "schedule.json") });
const B = await import("./buffer.mjs");
test.after(() => rm(dir, { recursive: true }));

const soon = (h = 2) => new Date(Date.now() + h * 3600e3).toISOString().replace("Z", "+00:00");
const base = (o = {}) => ({ key: "2026-12-30-tiktok-pop", platform: "tiktok", due: soon(), text: "Neuralese Pop, 6 am to noon. #AImusic", video: "v.mp4", approved: "yes", ...o });

test("TikTok: the AI-generated flag is always set, and the caption says AI-assisted", () => {
  const input = B.postInput(base(), "ch", "as1");
  assert.deepEqual(input.metadata, { tiktok: { isAiGenerated: true } }, "TikTok posts must carry Buffer's AI-generated flag");
  assert.match(input.text, /AI-assisted/, "TikTok captions must say AI-assisted");
  assert.equal(input.text, "Neuralese Pop, 6 am to noon. AI-assisted. #AImusic");
  assert.equal(B.withDisclosure("Already AI-assisted. #a", "tiktok"), "Already AI-assisted. #a");
  assert.equal(B.withDisclosure("No hashtags", "tiktok"), "No hashtags AI-assisted.");
});

test("every TikTok post in schedule.json would go out flagged and labelled", async () => {
  const s = JSON.parse(await readFile(new URL("./schedule.json", import.meta.url), "utf8"));
  for (const p of s.posts.filter((x) => x.platform === "tiktok")) {
    const input = B.postInput(p, "ch", "as");
    assert.equal(input.metadata?.tiktok?.isAiGenerated, true, `${p.key}: AI-generated flag`);
    assert.match(input.text, /AI-assisted/, `${p.key}: caption says AI-assisted`);
  }
});

test("X posts keep their text, get no TikTok flag, and must fit 280", () => {
  const input = B.postInput(base({ platform: "x", text: "Hello machinefrequency.com AI-assisted clip." }), "ch", "as1");
  assert.equal(input.metadata, undefined);
  assert.equal(input.text, "Hello machinefrequency.com AI-assisted clip.");
  assert.equal(B.xLength("see machinefrequency.com/mcp"), 4 + 23);
  assert.ok(B.problems(base({ platform: "x", video: null, text: "x".repeat(281) })).some((m) => /280/.test(m)));
  assert.ok(B.problems(base({ platform: "x", text: "a clip without the label" })).some((m) => /AI-assisted/.test(m)));
});

test("only approved, well-formed posts pass", () => {
  assert.deepEqual(B.problems(base()), []);
  assert.ok(B.problems(base({ approved: "no" })).some((m) => /approved/.test(m)));
  assert.ok(B.problems(base({ approved: true })).some((m) => /approved/.test(m)), "approved must be the word yes");
  assert.ok(B.problems(base({ due: "2026-12-30T19:00:00" })).some((m) => /offset/.test(m)));
  assert.ok(B.problems(base({ video: null })).some((m) => /video/.test(m)));
  assert.ok(B.problems(base({ key: "Bad Key" })).length);
});

test("pick: approved only, never twice, within the window, and within the free queue", () => {
  const now = Date.now();
  const posts = [
    base({ key: "a-x", platform: "x", video: null, text: "hi", due: soon(1) }),
    base({ key: "b-x", platform: "x", video: null, text: "hi", due: soon(5), approved: "no" }),
    base({ key: "c-x", platform: "x", video: null, text: "hi", due: soon(24 * 5) }), // outside 3 days
    base({ key: "d-x", platform: "x", video: null, text: "hi", due: soon(0.1) }), // under 15 minutes
    base({ key: "e-tt", due: soon(3) }),
    base({ key: "f-tt", due: soon(4) }),
  ];
  assert.deepEqual(B.pick(posts, [], {}, now).map((p) => p.key), ["a-x", "e-tt", "f-tt"]);
  assert.deepEqual(B.pick(posts, [{ key: "a-x" }], {}, now).map((p) => p.key), ["e-tt", "f-tt"], "a queued key is never picked again");
  assert.deepEqual(B.pick(posts, [{ key: "a-x", cancelled_at: "x" }], {}, now).map((p) => p.key), ["a-x", "e-tt", "f-tt"], "a cancelled key can be queued again");
  assert.deepEqual(B.pick(posts, [], { tiktok: 9 }, now).map((p) => p.key), ["a-x", "e-tt"], "only one TikTok slot left");
  assert.deepEqual(B.pick(posts, [], { x: 10, tiktok: 10 }, now), [], "free queues full");
});

// ---------- queue / status / cancel against a stand-in Buffer ----------
let created = [], deleted = [], state = "scheduled", channels;
globalThis.fetch = async (url, { body }) => {
  const reply = (data) => new Response(JSON.stringify(data), { status: 200 });
  if (String(url).includes("uploads.")) return reply({ id: "as1", status: "processing" });
  const { query, variables } = JSON.parse(body);
  if (query.includes("createPost")) { created.push(variables.input); return reply({ data: { createPost: { __typename: "PostActionSuccess", post: { id: `p${created.length}`, status: "scheduled", dueAt: variables.input.dueAt, schedulingType: "automatic" } } } }); }
  if (query.includes("deletePost")) { deleted.push(variables.id); return reply({ data: { deletePost: { __typename: "DeletePostSuccess" } } }); }
  if (query.includes("assets(")) return reply({ data: { assets: { edges: [{ node: { id: "as1", status: "ready" } }] } } });
  if (query.includes("posts(")) return reply({ data: { posts: { edges: [] } } });
  if (query.includes("post(")) return reply({ data: { post: { id: variables.id, status: state, error: null } } });
  if (query.includes("channels(")) return reply({ data: { channels } });
  return reply({ data: { account: { organizations: [{ id: "o1", name: "MF" }] } } });
};

test("queue: never twice, flagged TikTok, cancel before it is sent", async () => {
  channels = [{ id: "chx", name: "MachineFreq", service: "twitter", isDisconnected: false }, { id: "cht", name: "machinefrequency", service: "tiktok", isDisconnected: false }];
  const video = path.join(dir, "v.mp4"); await writeFile(video, "video");
  const posts = [base({ key: "t-one", video }), base({ key: "x-one", platform: "x", video: null, text: "Text only." }), base({ key: "x-unapproved", platform: "x", video: null, text: "No.", approved: "no" })];
  await writeFile(process.env.MF_SCHEDULE, JSON.stringify({ channels: { x: "machinefreq", tiktok: "machinefrequency" }, posts }));
  await assert.rejects(B.queue("x-unapproved"), /not approved/);
  await assert.rejects(B.queue("nope"), /isn't in schedule/);
  assert.equal(created.length, 0, "nothing reaches Buffer when a check fails");
  await B.queue("t-one");
  assert.equal(created[0].channelId, "cht");
  assert.deepEqual(created[0].metadata, { tiktok: { isAiGenerated: true } });
  assert.match(created[0].text, /AI-assisted/);
  await assert.rejects(B.queue("t-one"), /never twice/);
  await B.queue("x-one");
  assert.equal(created[1].channelId, "chx"); assert.equal(created[1].assets, undefined);
  state = "sent"; await assert.rejects(B.cancel("x-one"), /Too late/); state = "scheduled";
  await B.cancel("x-one"); assert.deepEqual(deleted, ["p2"]);
  const rows = JSON.parse(await readFile(process.env.MF_LEDGER, "utf8"));
  assert.equal(rows.length, 2); assert.ok(rows[1].cancelled_at);
  channels = [channels[0], { ...channels[0], id: "dup" }];
  await assert.rejects(B.queue("x-one"), /should have one/);
});

test("topup: X only; a TikTok channel that is unset or not connected is skipped, not a failure", async () => {
  created = [];
  channels = [{ id: "chx", name: "MachineFreq", service: "twitter", isDisconnected: false }];
  const posts = [base({ key: "tu-x", platform: "x", video: null, text: "Text only." }), base({ key: "tu-tt", video: path.join(dir, "v.mp4") })];
  await writeFile(process.env.MF_SCHEDULE, JSON.stringify({ channels: { x: "MachineFreq", tiktok: null }, posts }));
  let r = await B.topup();
  assert.deepEqual(r.done, ["tu-x"]); assert.deepEqual(r.failed, []);
  assert.match(r.skipped.join(), /tiktok: no channel set/);
  assert.equal(created.length, 1); assert.equal(created[0].channelId, "chx");
  await writeFile(process.env.MF_SCHEDULE, JSON.stringify({ channels: { x: "MachineFreq", tiktok: "machinefrequency" }, posts }));
  r = await B.topup();
  assert.deepEqual(r.done, []); assert.deepEqual(r.failed, [], "tu-x is never queued twice, and TikTok isn't tried");
  assert.match(r.skipped.join(), /tiktok: Buffer has 0 tiktok channels/);
});

test("schedule.json: TikTok posts are on hold and the TikTok channel is unset", async () => {
  const s = JSON.parse(await readFile(new URL("./schedule.json", import.meta.url), "utf8"));
  assert.equal(s.channels.tiktok, null);
  for (const p of s.posts.filter((x) => x.platform === "tiktok")) assert.equal(p.approved, "no", p.key);
});

test("a post scheduled by hand elsewhere is never queued, even if approved", async () => {
  assert.ok(B.problems(base({ manual: "x-scheduler" })).some((m) => /by hand/.test(m)));
  assert.deepEqual(B.pick([base({ key: "hand-x", platform: "x", video: null, text: "hi", due: soon(2), manual: "x-scheduler" })], [], {}), []);
  const s = JSON.parse(await readFile(new URL("./schedule.json", import.meta.url), "utf8"));
  const hand = s.posts.filter((p) => p.manual).map((p) => p.key).sort();
  assert.deepEqual(hand, ["2026-12-29-x-00", "2026-12-29-x-01", "2026-12-29-x-02", "2026-12-31-x-05"]);
});

