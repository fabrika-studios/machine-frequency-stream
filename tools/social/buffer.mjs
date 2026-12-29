// Schedules one video post on Machine Frequency's X channel through Buffer.
// node tools/social/buffer.mjs check                          read-only: is the channel connected?
// node tools/social/buffer.mjs schedule <video> <text file> <ISO time>
// Needs BUFFER_API_KEY. The log is public, so it never prints the key, IDs or any other channel's name.
import fs from "node:fs"; import path from "node:path";
const KEY = process.env.BUFFER_API_KEY, HANDLE = "machinefreq", [mode, video, textFile, due] = process.argv.slice(2);
const stop = (m) => { console.log(`STOPPED: ${m}`); process.exit(1); };
if (!KEY) stop("BUFFER_API_KEY is not set");
async function gql(query, variables = {}) {
  const r = await fetch("https://api.buffer.com", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${KEY}` }, body: JSON.stringify({ query, variables }), signal: AbortSignal.timeout(30000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.errors) stop(`Buffer answered ${r.status}: ${(j.errors || []).map((e) => e.message).join("; ")}`);
  return j.data;
}
const orgs = (await gql("query { account { organizations { id } } }")).account.organizations;
const found = [];
for (const o of orgs) {
  const { channels } = await gql("query($o: OrganizationId!) { channels(input: { organizationId: $o }) { id name service isDisconnected isLocked isQueuePaused } }", { o: o.id });
  console.log(`organization with ${channels.length} channel(s)`);
  for (const c of channels) if (c.service === "twitter" && c.name.replace(/^@/, "").toLowerCase() === HANDLE) found.push({ ...c, org: o.id });
}
if (found.length !== 1) stop(`expected one X channel called ${HANDLE}, found ${found.length}`);
const ch = found[0]; console.log("X channel found", { disconnected: ch.isDisconnected, locked: ch.isLocked, queuePaused: ch.isQueuePaused });
if (ch.isDisconnected || ch.isLocked || ch.isQueuePaused) stop("the channel can't post right now");
const queued = async () => (await gql("query($i: PostsInput!) { posts(first: 50, input: $i) { edges { node { id text dueAt status assets { mimeType } } } } }", { i: { organizationId: ch.org, filter: { status: ["scheduled"], channelIds: [ch.id] } } })).posts.edges.map((e) => e.node);
const before = await queued(); console.log(`posts already scheduled: ${before.length}`, before.map((p) => p.dueAt));
if (mode !== "schedule") { console.log("CHECK OK"); process.exit(0); }

const text = fs.readFileSync(textFile, "utf8").trim(), at = new Date(due);
if (!text || !(at > Date.now() + 5 * 60000)) stop("needs a text and a time at least five minutes ahead");
if (before.some((p) => p.text.trim() === text)) stop("this post is already scheduled");
const b64 = (s) => Buffer.from(s).toString("base64"), body = fs.readFileSync(video);
const up = await fetch("https://uploads.buffer.com/uploads", { method: "POST", body, signal: AbortSignal.timeout(300000), headers: { Authorization: `Bearer ${KEY}`, "Tus-Resumable": "1.0.0", "Content-Type": "application/offset+octet-stream", "Upload-Length": String(body.length), "Upload-Metadata": `filename ${b64(path.basename(video))},organizationId ${b64(ch.org)}` } });
const asset = await up.json().catch(() => ({}));
if (up.status !== 201 || asset.status !== "ready" || asset.type !== "video") stop(`upload answered ${up.status}: ${asset.error || asset.status || "no detail"}`);
console.log("video uploaded", asset.size === body.length ? "whole" : "SIZE DIFFERS", asset.video);
const { createPost } = await gql("mutation($i: CreatePostInput!) { createPost(input: $i) { ... on PostActionSuccess { post { id } } ... on MutationError { message } } }", { i: { text, channelId: ch.id, schedulingType: "automatic", mode: "customScheduled", dueAt: at.toISOString(), aiAssisted: true, assets: [{ video: { id: asset.id } }], metadata: { twitter: { isAiGenerated: true } } } });
if (!createPost.post) stop(`Buffer refused the post: ${createPost.message}`);
const mine = (await queued()).find((p) => p.id === createPost.post.id);
if (!mine) stop("the post was created but is not in the schedule");
console.log("SCHEDULED", { dueAt: mine.dueAt, status: mine.status, media: mine.assets.map((a) => a.mimeType), textMatches: mine.text.trim() === text });
