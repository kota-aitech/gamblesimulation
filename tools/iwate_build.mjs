/* 岩手競馬（水沢・盛岡）の当日ページ iwate.html を作る。2026-11-30 にこたの依頼「岩手競馬も今日だけ」で作った単発版。
   データ元は地方競馬情報サイト keiba.go.jp（ばんえいと同じ。lib/bn.mjs の取得とキャッシュを BN_BABA で場を変えて使う）。
     IW_BABA  既定 11（水沢）。盛岡は 10
     IW_DATE  既定 今日（YYYYMMDD）
   予想は学習していない簡易指数：単勝オッズの対数確率を土台に、近走の相対着順・着差・同じ場同じ距離の持ち時計を固定の重みで足す。
   検証はしていないので、画面に「未検証」と出す（外さないこと）。
   締切（発走2分前）を過ぎて最初に作ったときの印を data/iwate/preds.<日付>.json に固定し、結果はその印で精算する。 */
process.env.BN_BABA = process.env.IW_BABA || process.env.BN_BABA || '11';
const { get, urlOf, ymdOf, text, num, zen, ROOT } = await import('./lib/bn.mjs');
const { parseRaceList, parseCard, parseResult } = await import('./lib/bnpage.mjs');
const { inject } = await import('./lib/embed.mjs');
import fs from 'node:fs';
import path from 'node:path';

const BABA = process.env.BN_BABA;
const VENUE = { '10': '盛岡', '11': '水沢' }[BABA] || '岩手';
const YMD = process.env.IW_DATE || ymdOf(new Date());
const TTL = 0.007; // 10分
const now = new Date();
const minsOf = hm => { const [h, m] = hm.split(':').map(Number); return h * 60 + m; };
const nowMin = YMD === ymdOf(now) ? now.getHours() * 60 + now.getMinutes() : (YMD < ymdOf(now) ? 9999 : -1);

/* 前5走：ばんえい用の parseCard は馬場水分・積載の形を前提にしているので、サラ系の形で読み直す
   1段目「3 26.11.16 重 12頭 / 水沢 右1600 2番」 2段目 競走名 3段目「4人 488 山本紀 56.0」 4段目「1:42.3 9-9-10-8 38.2」 5段目「2.2 ヤクジョ」 */
function parsePast(block) {
  const b = block.replace(/<table class="arrival[\s\S]*?<\/table>/, '');
  const t = s => text(s).replace(/\u3000/g, ' ');
  /* 1頭＝5行。各行の末尾5セルが前5走（空のコマもセルはある）。中央の出走は競走名のリンクが無いので、行ごとに位置で読む */
  const rows = ('<tr>' + b).split(/<tr[\s>]/).slice(1).map(r => [...r.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(m => m[1]));
  const tail = i => (rows[i] || []).slice(-5);
  const [R1, R2, R3, R4, R5] = [0, 1, 2, 3, 4].map(tail);
  const out = [];
  for (let i = 0; i < 5; i++) {
    const m = t(R1[i] || '').match(/^(\S+)\s+(\d\d)\.(\d\d)\.(\d\d)\s+(\S+)\s+(\d+)頭\s+(.+?)\s+(右|左|直)?(\d+)\s+(\d+)番/);
    if (!m) continue;
    const m3 = t(R3[i] || '').match(/(\d+)人\s+(\d+)?\s*(\S+)\s+([\d.]+)/);
    const m4 = t(R4[i] || '').match(/(\d:\d\d\.\d|\d\d\.\d)\s*([\d-]+)?\s*([\d.]+)?/);
    const m5 = t(R5[i] || '').match(/^(\d+\.\d)\s*(\S*)/);
    const tm = m4?.[1]; const sec = tm ? (tm.includes(':') ? Number(tm.split(':')[0]) * 60 + Number(tm.split(':')[1]) : Number(tm)) : null;
    out.push({
      pos: /^\d+$/.test(m[1]) ? Number(m[1]) : null, posTxt: m[1], date: `20${m[2]}-${m[3]}-${m[4]}`, baba: m[5], n: Number(m[6]),
      venue: m[7].replace(/\s/g, ''), turn: m[8] || '', dist: Number(m[9]), no: Number(m[10]),
      name: zen(t(R2[i] || '')) || null,
      pop: m3 ? Number(m3[1]) : null, bw: m3?.[2] ? Number(m3[2]) : null, jockey: m3?.[3] || null, kin: m3 ? Number(m3[4]) : null,
      time: sec, timeTxt: tm || null, pass: m4?.[2] ? m4[2].split('-').map(Number) : [], agari: m4?.[3] ? Number(m4[3]) : null,
      diff: m5 ? Number(m5[1]) : null, rival: m5?.[2] || null,
    });
  }
  return out;
}

const W = [1, .85, .7, .55, .45];
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
function predict(race) {
  const hs = race.horses.filter(h => !h.scratch);
  /* 同じ場・同じ距離の持ち時計（近5走の最速）をレース内で比べる */
  const best = h => { const ts = h.past.filter(p => p.venue === VENUE && p.dist === race.dist && p.time).map(p => p.time); return ts.length ? Math.min(...ts) : null; };
  const bs = hs.map(best).filter(v => v != null).sort((a, b) => a - b);
  const med = bs.length ? bs[Math.floor(bs.length / 2)] : null;
  for (const h of hs) {
    const ps = h.past.slice(0, 5); let sw = 0, f = 0, d = 0, e = 0, ew = 0;
    ps.forEach((p, i) => {
      if (p.pos == null || !p.n) return;
      sw += W[i]; f += W[i] * (1 - (p.pos - 1) / Math.max(1, p.n - 1));
      d += W[i] * (p.pos === 1 ? clamp(p.diff ?? 0, 0, 1) : -clamp(p.diff ?? 1.5, 0, 3));
      if (p.pass.length) { e += W[i] * (p.pass[0] - 1) / Math.max(1, p.n - 1); ew += W[i]; }
    });
    const b = best(h);
    h.f = { form: sw ? f / sw : null, diff: sw ? d / sw : null, spd: b != null && med != null ? clamp((med - b) / (race.dist / 1000), -2, 2) : null, runs: ps.length };
    h.epos = ew ? e / ew : null;
    h.uBase = 2.0 * ((h.f.form ?? 0.45) - 0.5) + 0.35 * (h.f.diff ?? -0.8) + 0.25 * (h.f.spd ?? 0);
  }
  const haveOdds = hs.every(h => h.odds > 0);
  const inv = hs.map(h => haveOdds ? 1 / h.odds : 0), si = inv.reduce((a, b) => a + b, 0);
  hs.forEach((h, i) => { h.pMkt = haveOdds ? inv[i] / si : null; });
  const U = hs.map(h => (haveOdds ? 0.85 * Math.log(h.pMkt) : 0) + (haveOdds ? 0.45 : 1.0) * h.uBase);
  const mx = Math.max(...U), ex = U.map(u => Math.exp(u - mx)), se = ex.reduce((a, b) => a + b, 0);
  hs.forEach((h, i) => { h.p = ex[i] / se; });
  const ord = hs.slice().sort((a, b) => b.p - a.p);
  ['◎', '○', '▲', '△', '△'].forEach((m, i) => { if (ord[i]) ord[i].mark = m; });
  race.order = ord.map(h => h.no); race.haveOdds = haveOdds;
  /* 展開：近走の1角（最初の通過順）の相対位置で4つに分ける */
  const ep = hs.filter(h => h.epos != null).sort((a, b) => a.epos - b.epos);
  race.flow = [[], [], [], []];
  ep.forEach((h, i) => { const g = h.epos <= 0.15 || i === 0 ? 0 : h.epos <= 0.4 ? 1 : h.epos <= 0.68 ? 2 : 3; race.flow[g].push(h.no); });
  for (const h of hs) { delete h.uBase; h.p = Math.round(h.p * 1000) / 1000; if (h.pMkt != null) h.pMkt = Math.round(h.pMkt * 1000) / 1000; }
}

function settle(race, pred) {
  const res = race.result; if (!res || !pred) return null;
  const top = res.order.slice(0, 3), win = top[0];
  const pay = res.pay || {}, payOf = (k, c) => (pay[k] || []).find(x => x.c === c)?.y || 0;
  const key = a => a.slice().sort((x, y) => x - y).join('-');
  const o = pred.order, out = { honWin: o[0] === win, top3Win: o.slice(0, 3).includes(win), bets: [] };
  out.bets.push({ k: '◎単勝', bet: 100, ret: o[0] === win ? payOf('win', String(win)) : 0 });
  const placeC = (pay.place || []).find(x => Number(x.c) === o[0]); out.bets.push({ k: '◎複勝', bet: 100, ret: placeC ? placeC.y : 0 });
  for (const k of [3, 4]) {
    const box = o.slice(0, k); const hit = top.length === 3 && top.every(n => box.includes(n));
    const pts = k === 3 ? 1 : 4;
    out.bets.push({ k: `${k}頭BOX三連複`, bet: pts * 100, ret: hit ? (pay.sanpuku || []).find(x => x.c.split('-').map(Number).sort((a, b) => a - b).join('-') === key(top))?.y || 0 : 0 });
  }
  return out;
}

/* ---------- 取り込み ---------- */
const list = parseRaceList(await get(urlOf('RaceList', YMD), { ttlDays: TTL }), YMD);
if (!list.races.length) { console.error(`${YMD} ${VENUE} の開催が見つからない`); process.exit(0); }
const PRED_F = path.join(ROOT, 'data', 'iwate', `preds.${YMD}.json`);
fs.mkdirSync(path.dirname(PRED_F), { recursive: true });
const preds = fs.existsSync(PRED_F) ? JSON.parse(fs.readFileSync(PRED_F, 'utf8')) : {};
const races = [];
for (const lr of list.races) {
  const post = lr.start ? minsOf(lr.start) : null;
  const done = post != null && nowMin >= post + 5;
  const html = await get(urlOf('DebaTable', YMD, lr.r), { ttlDays: done ? 1 : TTL });
  const card = parseCard(html, YMD, lr.r);
  const blocks = (html.match(/<section class="cardTable">([\s\S]*?)<\/section>/)?.[1] || '').split(/<tr class="tBorder">/).slice(1);
  const pastById = {}, kinById = {};
  for (const b of blocks) {
    const id = (b.match(/k_lineageLoginCode=(\d+)/) || [])[1]; if (!id) continue;
    pastById[id] = parsePast(b);
    const km = b.replace(/<table class="arrival[\s\S]*?<\/table>/, '').match(/<td>\s*([☆▲△★◇]?)\s*(\d{2}\.\d)[\s　]+[\d]+-/);
    kinById[id] = km ? { ap: km[1] || null, kin: Number(km[2]) } : {};
  }
  const cond = card.cond || '';
  const race = {
    r: lr.r, start: lr.start, name: card.name || lr.name, dist: lr.dist || card.dist, n: lr.n, weather: card.weather || lr.weather,
    baba: (cond.match(/馬場：(\S+)/) || [])[1] || null, turn: (cond.match(/（(右|左)）/) || [])[1] || null,
    cond: cond.replace(/\s*＊電話投票コード.*$/, ''), prize: card.prize,
    horses: card.entries.map(e => ({
      waku: e.waku, no: e.no, name: e.name, sexAge: e.sexAge, color: e.color, kin: kinById[e.horseId]?.kin ?? null, ap: kinById[e.horseId]?.ap ?? null,
      jockey: e.jockey, trainer: e.trainer, owner: e.owner, sire: e.sire, dam: e.dam, damsire: e.damsire,
      bw: e.bw, bwDiff: e.bwDiff, odds: e.odds, pop: e.pop, rec: e.recAll, recV: e.recVenue, recD: e.recDist,
      scratch: e.scratch || list.changes.some(c => c.r === lr.r && c.no === e.no && /取消|除外/.test(c.kind)) || null,
      past: pastById[e.horseId] || [],
    })),
  };
  predict(race);
  /* 締切（発走2分前）を過ぎたら、その時点の印を固定する。発走前に作ったものが無ければ、作れた最初の版（遅れ）で固定 */
  if (post != null && nowMin >= post - 2 && !preds[lr.r]) preds[lr.r] = { order: race.order, p: race.horses.filter(h => !h.scratch).map(h => [h.no, h.p]), at: now.toISOString(), late: Math.max(0, nowMin - (post - 2)), odds: race.haveOdds };
  if (done) {
    const rr = parseResult(await get(urlOf('RaceMarkTable', YMD, lr.r), { ttlDays: TTL }), YMD, lr.r);
    const fin = rr.entries.filter(e => e.pos != null).sort((a, b) => a.pos - b.pos);
    if (fin.length >= 3) race.result = { order: fin.map(e => e.no), rows: fin.slice(0, 5).map(e => ({ pos: e.pos, no: e.no, name: e.name, time: e.time, margin: e.margin, pop: e.pop, odds: e.odds })), pay: rr.pay };
  }
  race.pred = preds[lr.r] || null;
  race.settle = settle(race, race.pred);
  races.push(race);
}
fs.writeFileSync(PRED_F, JSON.stringify(preds));
const sum = { races: 0, hon: 0, top3: 0, bets: {} };
for (const r of races) if (r.settle) {
  sum.races++; if (r.settle.honWin) sum.hon++; if (r.settle.top3Win) sum.top3++;
  for (const b of r.settle.bets) { const s = sum.bets[b.k] ||= { bet: 0, ret: 0, hit: 0 }; s.bet += b.bet; s.ret += b.ret; if (b.ret > 0) s.hit++; }
}
const data = { venue: VENUE, date: YMD, built: now.toISOString(), changes: list.changes, races, sum };
const out = path.join(ROOT, 'data', 'iwate', `day.${YMD}.json`);
fs.writeFileSync(out, JSON.stringify(data));
inject('iwate.html', 'NKIWATE', 'IW', data);
console.error(`${VENUE} ${YMD} ${races.length}R（結果 ${races.filter(r => r.result).length}R・印の固定 ${Object.keys(preds).length}R）`);
