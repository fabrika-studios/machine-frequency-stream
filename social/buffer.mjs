#!/usr/bin/env node
// Machine Frequency's social posts through Buffer: @MachineFreq on X. TikTok support is kept but on hold
// (MF has no TikTok account yet, 28 Dec 2026): its posts stay unapproved and its channel unset.
// Posts come only from social/schedule.json, and only those marked approved: "yes" by the owner.
// Nothing here is automatic beyond queueing those approved posts at Buffer a few days ahead.
//
//   node social/buffer.mjs check            read-only: the key works; lists the connected channels
//   node social/buffer.mjs topup [days]     queue approved posts due in the next <days> (default 3), within Buffer's free limits
//   node social/buffer.mjs schedule <key>   queue one approved post now
//   node social/buffer.mjs status <key>     scheduled, sent (with its link) or failed
//   node social/buffer.mjs cancel <key>     the owner's veto, before it is sent
//   node social/buffer.mjs list             read-only: posts waiting at Buffer, per channel
//
// Rules built in:
// - every TikTok post carries Buffer's AI-generated flag and says "AI-assisted" in the caption (tested);
// - a key is never queued twice (social/posted.json; a cancelled key can be queued again);
// - Buffer's free plan holds 10 queued posts per channel, so topup only fills the gap;
// - X text must fit 280 characters (links count as 23).
// Needs BUFFER_API_KEY (GitHub secret in this repository).

import { readFile, writeFile, stat } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

const API = "https://api.buffer.com", UPLOADS = "https://uploads.buffer.com/uploads";
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SCHEDULE = process.env.MF_SCHEDULE || path.join(ROOT, "social/schedule.json");
const LEDGER = process.env.MF_LEDGER || path.join(ROOT, "social/posted.json");
export const FREE_QUEUE = 10; // Buffer free plan: queued posts per channel
const SERVICE = { x: "twitter", tiktok: "tiktok" };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const apiKey = () => { const v = process.env.BUFFER_API_KEY; if (!v) throw new Error("BUFFER_API_KEY is missing."); return v.trim(); };

// ---------- Pure rules (tested in buffer.test.mjs) ----------
export const xLength = (t) => t.replace(/https?:\/\/\S+|\b[\w-]+(\.[\w-]+)*\.(com|au|io|ai|org|net)(\/\S*)?/g, "x".repeat(23)).length;

/** TikTok captions say it in words too: "AI-assisted." goes before the hashtags if it isn't there. */
export function withDisclosure(text, platform) {
  if (platform !== "tiktok" || /AI-assisted/i.test(text)) return text;
  const m = text.match(/^([\s\S]*?)(\s*(?:#\w+\s*)+)$/);
  return m ? `${m[1].trimEnd()} AI-assisted.${m[2].replace(/^\s*/, " ")}` : `${text.trimEnd()} AI-assisted.`;
}

/** The checks a post must pass before anything is sent to Buffer. Returns a list of problems. */
export function problems(p) {
  const out = [];
  if (!p || typeof p !== "object") return ["not a post"];
  if (!/^[a-z0-9][a-z0-9-]{2,60}$/.test(p.key || "")) out.push("key must be lower-case letters, digits and dashes");
  if (!SERVICE[p.platform]) out.push("platform must be x or tiktok");
  if (p.approved !== "yes") out.push("not approved by the owner (approved: yes)");
  if (p.manual) out.push(`scheduled by hand (${p.manual}): never queued in Buffer, or it would go out twice`);
  if (!/(Z|[+-]\d\d:\d\d)$/.test(p.due || "") || Number.isNaN(Date.parse(p.due))) out.push("due needs a time with its offset, e.g. 2026-12-29T19:00:00+11:00");
  if (!p.text || !p.text.trim()) out.push("text is empty");
  if (p.platform === "tiktok" && !p.video) out.push("a TikTok post needs a video");
  if (p.platform === "x" && p.text && xLength(p.text) > 280) out.push(`text is ${xLength(p.text)} characters on X; the limit is 280`);
  if (p.platform === "x" && p.video && !/AI-assisted/i.test(p.text || "")) out.push("an X post with a clip must say AI-assisted");
  return out;
}

/** What Buffer's createPost receives. TikTok always gets the AI-generated flag; there is no way to switch it off. */
export function postInput(p, channelId, assetId) {
  const input = { channelId, text: withDisclosure(p.text.trim(), p.platform), mode: "customScheduled", schedulingType: "automatic", dueAt: new Date(p.due).toISOString(), needsApproval: false };
  if (assetId) input.assets = [{ video: { id: assetId } }];
  if (p.platform === "tiktok") input.metadata = { tiktok: { isAiGenerated: true } };
  return input;
}

/** Which approved posts to queue now: due within `days`, not yet queued, at least 15 minutes ahead,
 *  and no more per channel than Buffer's free queue has room for. Earliest first. */
export function pick(posts, ledgerRows, queued, now = Date.now(), days = 3) {
  const taken = new Set(ledgerRows.filter((r) => !r.cancelled_at).map((r) => r.key));
  const room = { x: FREE_QUEUE - (queued.x || 0), tiktok: FREE_QUEUE - (queued.tiktok || 0) };
  const out = [];
  for (const p of [...posts].sort((a, b) => Date.parse(a.due) - Date.parse(b.due))) {
    if (problems(p).length || taken.has(p.key)) continue;
    const t = Date.parse(p.due);
    if (t - now < 15 * 60000 || t - now > days * 86400000) continue;
    if (room[p.platform] <= 0) continue;
    room[p.platform]--; out.push(p);
  }
  return out;
}

// ---------- Buffer ----------
async function gql(query, variables = {}) {
  const res = await fetch(API, { method: "POST", headers: { Authorization: `Bearer ${apiKey()}`, "Content-Type": "application/json" }, body: JSON.stringify({ query, variables }), signal: AbortSignal.timeout(30000) });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || j.errors?.length) throw new Error(`Buffer: ${res.status} ${(j.errors ?? []).map((e) => e.message).join("; ")}`.trim());
  return j.data;
}

export async function channels() {
  const orgs = (await gql("query { account { organizations { id name } } }")).account.organizations;
  const all = [];
  for (const o of orgs) {
    const list = (await gql("query ($org: OrganizationId!) { channels(input: { organizationId: $org }) { id name service isDisconnected isQueuePaused } }", { org: o.id })).channels;
    for (const c of list) all.push({ ...c, organizationId: o.id });
  }
  return all;
}

const readJson = (f, empty) => readFile(f, "utf8").then(JSON.parse).catch((e) => { if (e.code === "ENOENT") return empty; throw e; });
const schedule = () => readJson(SCHEDULE, { channels: {}, posts: [] });
const ledger = () => readJson(LEDGER, []);
const save = (rows) => writeFile(LEDGER, JSON.stringify(rows, null, 2) + "\n");
const live = (rows, k) => rows.find((r) => r.key === k && !r.cancelled_at);

/** The one channel we post to on a platform, by the name set in schedule.json. Anything else in Buffer is never used. */
export async function channel(platform) {
  const name = (await schedule()).channels?.[platform];
  if (!name) throw new Error(`schedule.json has no ${platform} channel name yet: run check and copy the name in.`);
  const found = (await channels()).filter((c) => c.service === SERVICE[platform] && c.name.toLowerCase() === name.toLowerCase());
  if (found.length !== 1) throw new Error(`Buffer has ${found.length} ${SERVICE[platform]} channels called ${name}; it should have one.`);
  if (found[0].isDisconnected) throw new Error(`${name} is disconnected in Buffer: reconnect it at publish.buffer.com.`);
  return found[0];
}

async function upload(file, organizationId) {
  const bytes = await readFile(file), b64 = (x) => Buffer.from(x).toString("base64");
  if (bytes.length > 100e6) throw new Error(`${file} is over Buffer's 100 MB.`);
  const res = await fetch(UPLOADS, { method: "POST", body: bytes, signal: AbortSignal.timeout(180000), headers: {
    Authorization: `Bearer ${apiKey()}`, "Tus-Resumable": "1.0.0", "Content-Type": "application/offset+octet-stream", "Upload-Length": String(bytes.length),
    "Upload-Metadata": `filename ${b64(path.basename(file))},organizationId ${b64(organizationId)}` } });
  const a = await res.json().catch(() => ({}));
  if (!res.ok || !a.id) throw new Error(`Buffer upload: ${res.status} ${a.message ?? a.error ?? ""}`.trim());
  let status = a.status;
  for (let i = 0, wait = 5000; status === "processing" && i < 8; i++, wait = Math.min(wait * 2, 60000)) {
    await sleep(process.env.BUFFER_FAST ? 1 : wait);
    const d = await gql("query ($org: OrganizationId!, $ids: [AssetId!]) { assets(input: { organizationId: $org, ids: $ids }) { edges { node { id status } } } }", { org: organizationId, ids: [a.id] });
    status = d.assets.edges[0]?.node.status;
  }
  if (status !== "ready") throw new Error(`Buffer's copy of the video is "${status}", not ready: nothing was scheduled.`);
  return a.id;
}

export async function queuedCount(platform) {
  const c = await channel(platform);
  const d = await gql("query ($org: OrganizationId!, $ch: ChannelId!) { posts(input: { organizationId: $org, filter: { status: [scheduled], channelIds: [$ch] } }) { edges { node { id dueAt text } } } }", { org: c.organizationId, ch: c.id });
  return d.posts.edges.map((e) => e.node);
}

/** Queues one post from schedule.json. The ledger is saved straight after Buffer accepts it. */
export async function queue(k) {
  const rows = await ledger();
  if (live(rows, k)) throw new Error(`${k} is already queued or posted: never twice.`);
  const p = (await schedule()).posts.find((x) => x.key === k);
  if (!p) throw new Error(`${k} isn't in schedule.json.`);
  const bad = problems(p);
  if (bad.length) throw new Error(`${k} can't be queued: ${bad.join("; ")}.`);
  if (Date.parse(p.due) - Date.now() < 10 * 60000) throw new Error(`${k} is due in under 10 minutes: too late to queue.`);
  const c = await channel(p.platform);
  let asset = null;
  if (p.video) {
    const file = path.resolve(ROOT, p.video);
    await stat(file).catch(() => { throw new Error(`${p.video} doesn't exist yet.`); });
    asset = await upload(file, c.organizationId);
  }
  const r = (await gql("mutation ($input: CreatePostInput!) { createPost(input: $input) { __typename ... on PostActionSuccess { post { id status dueAt schedulingType } } ... on MutationError { message } } }", { input: postInput(p, c.id, asset) })).createPost;
  if (!r.post) throw new Error(`Buffer didn't take ${k}: ${r.message ?? r.__typename}`);
  rows.push({ key: k, platform: p.platform, id: r.post.id, due_at: new Date(p.due).toISOString(), queued_at: new Date().toISOString() });
  await save(rows); // first, so nothing below can lead to a second post
  if (r.post.schedulingType !== "automatic" || Math.abs(Date.parse(r.post.dueAt) - Date.parse(p.due)) > 60000) throw new Error(`${k} was queued, but not as asked (${r.post.schedulingType}, ${r.post.dueAt}): check it in Buffer, or cancel it.`);
  return r.post;
}

export async function topup(days = 3) {
  const s = await schedule(), rows = await ledger();
  const queued = {}, skipped = [];
  for (const pl of ["x", "tiktok"]) {
    // A channel that isn't set in schedule.json, or isn't connected in Buffer, is skipped, not an error.
    if (!s.channels?.[pl]) { queued[pl] = FREE_QUEUE; skipped.push(`${pl}: no channel set`); continue; }
    try { queued[pl] = (await queuedCount(pl)).length; }
    catch (e) { queued[pl] = FREE_QUEUE; skipped.push(`${pl}: ${e.message}`); }
  }
  const done = [], failed = [];
  for (const p of pick(s.posts, rows, queued, Date.now(), days)) {
    try { await queue(p.key); done.push(p.key); } catch (e) { failed.push(`${p.key}: ${e.message}`); }
  }
  return { done, failed, queued, skipped };
}

export async function status(k) {
  const row = live(await ledger(), k);
  if (!row) throw new Error(`Nothing queued as ${k}.`);
  return (await gql("query ($id: PostId!) { post(input: { id: $id }) { id status dueAt sentAt externalLink error { message } } }", { id: row.id })).post;
}

export async function cancel(k) {
  const rows = await ledger(), row = live(rows, k);
  if (!row) throw new Error(`Nothing queued as ${k}.`);
  const p = await status(k);
  if (p.status === "sent" || p.status === "sending") throw new Error(`Too late: ${k} is ${p.status}. Delete it on ${row.platform === "x" ? "X" : "TikTok"} instead.`);
  const r = (await gql("mutation ($id: PostId!) { deletePost(input: { id: $id }) { __typename ... on MutationError { message } } }", { id: row.id })).deletePost;
  if (r.__typename !== "DeletePostSuccess") throw new Error(`Buffer didn't cancel it: ${r.message ?? r.__typename}`);
  row.cancelled_at = new Date().toISOString();
  await save(rows);
}

const sydney = (t) => new Date(t).toLocaleString("en-AU", { timeZone: "Australia/Sydney", dateStyle: "full", timeStyle: "short" });
const main = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (main) try {
  const [cmd, arg] = process.argv.slice(2);
  if (cmd === "check") {
    const all = await channels();
    console.log(`Buffer works: ${all.length} channel(s) connected (the free plan allows 3).`);
    for (const c of all) console.log(`  ${c.service} ${c.name}${c.isDisconnected ? " (DISCONNECTED)" : ""}${c.isQueuePaused ? " (queue paused)" : ""}`);
    const s = await schedule();
    for (const pl of ["x", "tiktok"]) console.log(`schedule.json ${pl}: ${s.channels?.[pl] || "(not set: copy the name from above)"}`);
  } else if (cmd === "topup") {
    const r = await topup(arg ? +arg : 3);
    for (const k of r.skipped) console.log(`skipped ${k}`);
    console.log(`Queued at Buffer before: X ${r.queued.x}, TikTok ${r.queued.tiktok} (limit ${FREE_QUEUE} each; a skipped channel shows the limit).`);
    for (const k of r.done) console.log(`✔ queued ${k}`);
    for (const f of r.failed) console.error(`✖ ${f}`);
    if (!r.done.length && !r.failed.length) console.log("Nothing to queue: no approved posts due in the window.");
    if (r.failed.length) process.exitCode = 1;
  } else if (cmd === "schedule" && arg) {
    const p = await queue(arg);
    console.log(`✔ ${arg} will be posted by Buffer on ${sydney(p.dueAt)} (Sydney).`);
  } else if (cmd === "status" && arg) {
    const p = await status(arg);
    console.log(`${arg}: ${p.status}, ${p.sentAt ? `sent ${sydney(p.sentAt)}` : `due ${sydney(p.dueAt)}`} ${p.externalLink ?? ""}`.trim());
    if (p.error || p.status === "error") { console.error(`✖ ${p.error?.message ?? "Buffer gives no reason"}`); process.exitCode = 1; }
  } else if (cmd === "cancel" && arg) {
    await cancel(arg);
    console.log(`✔ ${arg} is cancelled: it won't be posted.`);
  } else if (cmd === "list") {
    const s = await schedule();
    for (const pl of ["x", "tiktok"]) {
      if (!s.channels?.[pl]) { console.log(`${pl}: no channel set`); continue; }
      const list = await queuedCount(pl);
      for (const p of list) console.log(`${pl}  due ${sydney(p.dueAt)}  ${String(p.text).split("\n")[0].slice(0, 60)}`);
      console.log(`${list.length} post(s) waiting at Buffer for ${pl}.`);
    }
  } else { console.log("Usage: node social/buffer.mjs check | topup [days] | schedule <key> | status <key> | cancel <key> | list"); process.exitCode = 1; }
} catch (err) { console.error(String(err.message ?? err)); process.exitCode = 1; }
