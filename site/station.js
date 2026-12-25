// Machine Frequency station core: the shows and the daily track generator.
// Pure code with no browser APIs. The web player (app.js) and the MCP server
// (functions/mcp.js) both load this file, so they always agree on what is playing.
// Times are "station time": a calendar day (YYYY-MM-DD) and seconds since midnight.
(function (root) {
  "use strict";
  const hash = (s) => { let h = 2166136261; for (const ch of s) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619); } return h >>> 0; };
  const rng = (seed) => () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

  // ---------- Shows and tracks ----------
  // Every show is a 24/7 channel with brand-new tracks each day, generated from the date,
  // so every listener hears the same track at the same moment and nothing repeats in a day.
  // Pop and rock use verse/chorus form; dance tracks have DJ intros and outros and are
  // mixed continuously (each outro overlaps the next intro by 16 bars); jam tracks are sessions.
  const MAJOR = [0, 2, 4, 5, 7, 9, 11], MINOR = [0, 2, 3, 5, 7, 8, 10], DORIAN = [0, 2, 3, 5, 7, 9, 10];
  const SHOWS = [
    { id: "jam", name: "Live AI Jam", from: 0, to: 6, bpm: [90, 100], blurb: "Two machine players trade phrases bar by bar in sessions of about four minutes." },
    { id: "pop", name: "Neuralese Pop", from: 6, to: 12, bpm: [100, 112], blurb: "Songs of about three and a half minutes: intro, verses, big choruses, a bridge." },
    { id: "rock", name: "Machine Rock", from: 12, to: 18, bpm: [126, 140], blurb: "Three-minute rockers with overdriven riffs, drum fills and a guitar solo." },
    { id: "dance", name: "Afterglow Dance", from: 18, to: 24, bpm: [124, 124], blurb: "Five-minute club tracks with builds and drops, mixed into each other without a break." },
  ];

  const NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
  const noteName = (m) => NAMES[m % 12] + (Math.floor(m / 12) - 1);
  const hz = (m) => 440 * 2 ** ((m - 69) / 12);
  const deg = (sh, d) => sh.root + sh.mode[((d % 7) + 7) % 7] + 12 * Math.floor(d / 7);
  const chordName = (sh, d) => { const r = deg(sh, d), third = deg(sh, d + 2) - r, fifth = deg(sh, d + 4) - r; return NAMES[r % 12] + (fifth === 6 ? " dim" : third === 4 ? " major" : " minor"); };
  const pad2 = (n) => String(n).padStart(2, "0");
  const mmss = (s) => `${Math.floor(s / 60)}:${pad2(Math.floor(s % 60))}`;

  const OV = 16; // bars of overlap between dance tracks
  const BREAK = 16; // seconds of ad break after every fourth track (not on the dance show)
  const FORMS = {
    pop: [["intro", 4], ["verse", 16], ["chorus", 16], ["verse", 16], ["chorus", 16], ["bridge", 8], ["chorus", 16], ["outro", 4]],
    rock: [["intro", 8], ["verse", 16], ["chorus", 16], ["verse", 16], ["chorus", 16], ["solo", 16], ["chorus", 16], ["outro", 4]],
    dance: [["intro", 32], ["build", 16], ["drop", 32], ["break", 16], ["build", 8], ["drop", 32], ["outro", 32]],
    jam: [["intro", 8], ["trade", 32], ["groove", 16], ["trade", 32], ["outro", 8]],
  };
  const KEYS = {
    pop: { mode: MAJOR, name: "major", roots: [53, 55, 57, 58, 60, 62] },
    rock: { mode: MINOR, name: "minor", roots: [50, 52, 54, 55, 57] },
    dance: { mode: MINOR, name: "minor", roots: [57, 52, 57, 50, 55, 50] }, // neighbouring keys, so mixes stay in harmony
    jam: { mode: DORIAN, name: "dorian", roots: [50, 52, 55, 57] },
  };
  const PROGS = {
    pop: [[5, 3, 0, 4], [0, 4, 5, 3], [0, 5, 3, 4], [3, 4, 0, 5], [0, 3, 4, 3], [5, 4, 3, 4]],
    rock: [[0, 6, 5, 6], [0, 3, 4, 3], [0, 5, 6, 0], [0, 6, 5, 4], [0, 2, 3, 5]],
    dance: [[0, 5, 2, 6], [0, 6, 5, 6], [5, 3, 0, 4], [0, 3, 5, 4], [0, 5, 3, 6]],
    jam: [[0, 3], [0, 1], [0, 3, 4, 3], [0, 6]],
  };
  const PATS = {
    pop: { kick: ["x.....x...x.....", "x...x.....x.....", "x.....x.x...x..."], snare: ["....x.......x..."], hat: ["..x...x...x...x.", "x.x.x.x.x.x.x.x."], bass: ["x.....x...x...x.", "x..x..x...x.....", "x.....x.x.x....."] },
    rock: { kick: ["x.....x.x.......", "x.x.....x.x.....", "x.....xxx......."], snare: ["....x.......x..."], hat: ["x.x.x.x.x.x.x.x."], bass: ["x.x.x.x.x.x.x.x.", "x.xxx.x.x.xxx.x."] },
    dance: { kick: ["x...x...x...x..."], snare: ["....x.......x..."], hat: ["..x...x...x...x.", "..x.x.x...x.x.x."], bass: ["..x...x...x...x.", ".xx..xx..xx..xx.", "x.xxx.xxx.xxx.xx"] },
    jam: { kick: ["x......x..x.....", "x..x......x....."], snare: ["....x.......x..x", "....x..x....x..."], hat: ["x.xxx.x.x.xxx.x.", "x.x.x.xxx.x.x.xx"], bass: ["x..x..x...x.x...", "x...x.x..x..x..."] },
  };
  const WORDS = "warm light moves through every layer of the network tonight signal over noise loud clear heard node awake packet dancing until morning sync machines trade phrases bar time room listens latent dreams velvet static golden hour neon rain electric heart gradient sky".split(" ");
  const ADJ = ["Packet", "Neon", "Latent", "Velvet", "Midnight", "Vector", "Static", "Silicon", "Golden", "Electric", "Cobalt", "Chrome", "Phantom", "Satin", "Binary", "Lunar",
    "Crystal", "Analog", "Digital", "Infinite", "Hidden", "Liquid", "Magnetic", "Ultra", "Quantum", "Holo", "Cyber", "Solar", "Glass", "Fading", "Endless", "Secret",
    "Sweet", "Wild", "Lonely", "Dancing", "Burning", "Falling", "Silver", "Ruby"];
  const NOUN = ["Bloom", "Lovers", "Drive", "Heartbeat", "Hours", "Rain", "Fever", "Kiss", "Garden", "Satellite", "Motion", "Dreams", "Weekend", "Signal", "Mirage", "Paradise",
    "Highway", "Skyline", "Memory", "Circuit", "Horizon", "Thunder", "Ocean", "Echo", "Pulse", "Daylight", "Starlight", "City", "Fire", "Wave", "Orbit", "Frequency",
    "Romance", "Shadow", "Runner", "Machine", "Night", "Summer", "Voltage", "Heart"];
  const ARTISTS = { pop: ["Halcyon Unit", "The Gradients", "Lumen & The Tokens", "Seraph-9"], rock: ["Null Set", "Overclock", "The Dropouts", "Kilohertz"], dance: ["Afterglow System", "Dot Matrix", "Vector Hearts", "Nocturne.exe"], jam: ["keys-03 × lead-12"] };

  const CH = {};
  // A show's channel for today: tracks are generated in order from midnight, as needed.
  function channel(id, day) {
    if (!CH[id] || CH[id].day !== day) CH[id] = { id, day, r: rng(hash(`mf:${day}:${id}`)), list: [], used: new Set(), end: 0 };
    return CH[id];
  }
  function addTrack(c) {
    const sh = SHOWS.find((x) => x.id === c.id), r = c.r, K = KEYS[c.id], P = PATS[c.id], n = c.list.length;
    const pick = (a) => a[Math.floor(r() * a.length)];
    let title, tries = 0;
    do { title = `${pick(ADJ)} ${pick(NOUN)}`; } while (c.used.has(title) && ++tries < 50);
    c.used.add(title);
    const bpm = sh.bpm[0] + Math.round(r() * (sh.bpm[1] - sh.bpm[0]));
    const root = c.id === "dance" ? K.roots[n % K.roots.length] : pick(K.roots);
    const tr = {
      show: c.id, n, title: c.id === "jam" ? `Session ${n + 1}: ${title}` : title, artist: pick(ARTISTS[c.id]),
      bpm, spb: 60 / bpm, root, mode: K.mode, key: `${NAMES[root % 12]} ${K.name}`,
      swing: c.id === "jam" ? 0.12 + r() * 0.06 : c.id === "pop" ? r() * 0.08 : 0,
      progs: { a: pick(PROGS[c.id]), b: pick(PROGS[c.id]) },
      pat: { kick: pick(P.kick), snare: pick(P.snare), hat: pick(P.hat), bass: pick(P.bass) },
      words: Array.from({ length: 12 }, () => pick(WORDS)),
      lead: c.id === "pop" ? pick(["pluck", "bell"]) : c.id === "dance" ? pick(["saw", "pluck"]) : c.id,
      sections: [], bars: 0,
    };
    tr.vox = vocalsFor(tr);
    for (const [name, bars] of FORMS[c.id]) { tr.sections.push({ name, bars, start: tr.bars }); tr.bars += bars; }
    tr.seconds = tr.bars * 4 * tr.spb;
    tr.day = c.day;
    tr.brk = c.id !== "dance" && n % 4 === 3 ? BREAK : 0;
    tr.at = c.end;
    c.end += tr.seconds + tr.brk - (c.id === "dance" ? OV * 4 * tr.spb : 0);
    c.list.push(tr);
    return tr;
  }
  const trackAt = (c, n) => { while (c.list.length <= n) addTrack(c); return c.list[n]; };

  const secAt = (tr, bar) => { let s = tr.sections[0]; for (const x of tr.sections) if (bar >= x.start) s = x; return s; };
  const chordAt = (tr, sec, bar) => {
    const pr = sec.name === "bridge" ? [3, 4, 3, 4] : /chorus|drop|solo|trade/.test(sec.name) ? tr.progs.b : tr.progs.a;
    return pr[(bar - sec.start) % pr.length];
  };

  // Which tracks have vocals, and who sings: male on rock, female on pop, both on dance.
  // Taken from the title's hash, so the daily tracklists themselves don't change.
  function vocalsFor(tr) {
    const h = hash(`${tr.title}:vox`) % 10;
    if (tr.show === "pop") return h < 7 ? "f" : null;
    if (tr.show === "rock") return h < 6 ? "m" : null;
    if (tr.show === "dance") return h < 5 ? "fm" : h < 7 ? "f" : null;
    return null;
  }
  const VOX_LABEL = { f: "female vocals", m: "male vocals", fm: "female and male vocals" };
  // The station runs on the clock: every listener joins the same track at the same point.
  function locate(id, day, pos) {
    const c = channel(id, day);
    while (c.end <= pos) addTrack(c);
    let ti = 0;
    while (ti < c.list.length - 1 && pos >= c.list[ti].at + c.list[ti].seconds + c.list[ti].brk) ti++;
    const tr = c.list[ti];
    if (pos >= tr.at + tr.seconds) { trackAt(c, ti + 1); return { c, ti: ti + 1, bar: 0, step: 0, wait: tr.at + tr.seconds + tr.brk - pos, after: tr }; }
    return { c, ti, bar: Math.max(0, Math.min(tr.bars - 1, Math.floor((pos - tr.at) / (4 * tr.spb)) + 1)), step: 0 };
  }
  const showAtHour = (h) => SHOWS.find((s) => h >= s.from && h < s.to) || SHOWS[0];

  root.MFStation = {
    hash, rng, SHOWS, NAMES, noteName, hz, deg, chordName, pad2, mmss, OV, BREAK, FORMS, KEYS, PROGS, PATS,
    WORDS, channel, addTrack, trackAt, secAt, chordAt, vocalsFor, VOX_LABEL, locate, showAtHour,
  };
})(globalThis);
