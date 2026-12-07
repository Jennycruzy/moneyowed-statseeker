// A SIMULATED Statseeker server for the simulated estate. It answers the REST API v2.1 calls this tool makes, in the
// response shapes Statseeker documents (https://docs.statseeker.com/api/restful-api-latest/), so the claim engine talks
// to it exactly as it would to a real server. Point STATSEEKER_URL at a real server and nothing else changes.
//
//   POST /ss-auth                                   form user=...&password=...  ->  { access_token }
//   GET  /api/v2.1/cdt_device/?fields=...           devices, with ping_state as a value or as formats over a timefilter
//   GET  /api/v2.1/event_record/?fields=...         ping up/down event records over a timefilter
//   GET  /api/v2.1/<resource>/describe
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export function loadTruth(estateDir) {
  const t = JSON.parse(fs.readFileSync(path.join(estateDir, 'outages.json'), 'utf8'));
  const stores = new Map(fs.readFileSync(path.join(estateDir, 'stores.csv'), 'utf8').trim().split('\n').slice(1).map((l) => { const [store, segment, metro] = l.split(','); return [store, { segment, metro }]; }));
  return { ...t, stores };
}

const envelope = (type, rows, total) => ({
  version: '2.1', revision: '16', info: 'The Statseeker RESTful API',
  data: { success: true, errmsg: 'ok', time: Math.floor(Date.now() / 1000), objects: [{ type, sequence: 0, status: { success: true, errcode: 0 }, data_total: total, data: rows }] },
  links: [],
});

// "range = 1756684800 to 1759276800" or "range=now -45m to now"
export function parseRange(tf, now) {
  const m = /range\s*=\s*(.+?)\s+to\s+(.+?)\s*;?\s*$/i.exec(String(tf || ''));
  if (!m) return null;
  const at = (s) => { s = s.trim(); if (/^\d+$/.test(s)) return Number(s); const r = /^now(?:\s*-\s*(\d+)\s*([smhd]))?$/i.exec(s); if (!r) return null; return now - (r[1] ? Number(r[1]) * { s: 1, m: 60, h: 3600, d: 86400 }[r[2].toLowerCase()] : 0); };
  const a = at(m[1]), b = at(m[2]);
  return a == null || b == null ? null : [a, b];
}
const isFilter = (f) => { const m = /^IS\(\s*['"](.*)['"]\s*\)$/i.exec(String(f || '')); return m ? m[1] : null; };

export function createSim({ estateDir, user = 'api', password = 'statseeker', now: nowIso }) {
  const truth = loadTruth(estateDir);
  const now = Math.floor(Date.parse(nowIso || truth.now) / 1000);
  const devices = truth.devices.map((d, i) => ({ ...d, id: 1000 + i }));
  const byName = new Map(devices.map((d) => [d.name, d]));
  const down = new Map();
  for (const o of truth.outages) down.set(o.device, [...(down.get(o.device) || []), [o.start, o.end ?? Infinity]]);
  const downIn = (name, a, b) => (down.get(name) || []).reduce((s, [x, y]) => s + Math.max(0, Math.min(b, y) - Math.max(a, x)), 0);
  const isDown = (name, t) => (down.get(name) || []).some(([x, y]) => x <= t && t < y);

  // ping state transitions, as event records
  const events = [];
  for (const [name, list] of down) {
    const d = byName.get(name);
    let lastChange = Date.parse('2026-06-01T00:00:00Z') / 1000; // monitoring began
    for (const [x, y] of list.sort((p, q) => p[0] - q[0])) {
      events.push({ time: x, device: name, deviceid: d.id, entity: name, entityid: d.id, entityTypeName: 'cdt_device', event: 'ping_state', state: 'down', delta: x - lastChange });
      if (y !== Infinity && y <= now) { events.push({ time: y, device: name, deviceid: d.id, entity: name, entityid: d.id, entityTypeName: 'cdt_device', event: 'ping_state', state: 'up', delta: y - x }); lastChange = y; }
    }
  }
  events.sort((p, q) => p.time - q.time || p.deviceid - q.deviceid);
  events.forEach((e, i) => { e.eventid = 1; e.stateid = e.state === 'up' ? 1 : 2; e.id = String(5000000 + i); });

  const tokens = new Set();
  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    const send = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (req.method === 'POST' && u.pathname === '/ss-auth') {
      let b = ''; for await (const c of req) b += c;
      const f = new URLSearchParams(b);
      if (f.get('user') !== user || f.get('password') !== password) return send(401, { error: 'invalid credentials' });
      const t = crypto.randomBytes(16).toString('hex'); tokens.add(t);
      return send(200, { access_token: t, token_type: 'Bearer', expires_in: 3600 });
    }
    const auth = /^Bearer (\w+)$/.exec(req.headers.authorization || '');
    if (!auth || !tokens.has(auth[1])) return send(401, { version: '2.1', data: { success: false, errmsg: 'Authentication required', objects: [] } });
    const m = /^\/api\/v2\.1\/(\w+)\/?(describe|\d+)?\/?$/.exec(u.pathname);
    if (!m) return send(404, { data: { success: false, errmsg: 'unknown resource' } });
    const [, resource, extra] = m;
    const q = u.searchParams;
    const fields = (q.getAll('fields').join(',') || 'id,name').split(',').map((s) => s.trim()).filter(Boolean);
    const limit = q.has('limit') ? Number(q.get('limit')) : 50;
    const offset = Number(q.get('offset') || 0);
    const page = (rows) => (limit === 0 ? rows.slice(offset) : rows.slice(offset, offset + limit));

    if (extra === 'describe') {
      const f = resource === 'event_record' ? ['id', 'time', 'device', 'deviceid', 'entity', 'entityid', 'entityTypeName', 'event', 'eventid', 'state', 'stateid', 'delta', 'note'] : ['id', 'name', 'ipaddress', 'sysLocation', 'ping_poll', 'ping_state'];
      return send(200, envelope(resource, [{ name: resource, fields: Object.fromEntries(f.map((k) => [k, { title: k }])) }], 1));
    }
    if (resource === 'cdt_device') {
      let rows = devices;
      if (extra) rows = rows.filter((d) => d.id === Number(extra));
      const groups = q.get('groups');
      if (groups) { const g = new Set(groups.split(',')); rows = rows.filter((d) => { const s = truth.stores.get(d.store); return g.has(s.segment) || g.has(s.metro); }); }
      const nameIs = isFilter(q.get('name_filter'));
      if (nameIs) rows = rows.filter((d) => d.name === nameIs);
      const stateIs = isFilter(q.get('ping_state_filter'));
      if (stateIs) rows = rows.filter((d) => (isDown(d.name, now) ? 'down' : 'up') === stateIs);
      const range = parseRange(q.get('ping_state_timefilter'), now);
      const formats = (q.get('ping_state_formats') || '').split(',').filter(Boolean);
      const states = (q.get('ping_state_states') || 'up').split(',');
      const total = rows.length;
      const out = page(rows).map((d) => {
        const r = {};
        for (const f of fields) {
          if (f === 'id') r.id = d.id; else if (f === 'name') r.name = d.name; else if (f === 'ipaddress') r.ipaddress = d.ip;
          else if (f === 'sysLocation') r.sysLocation = truth.stores.get(d.store).metro; else if (f === 'ping_poll') r.ping_poll = 'on';
          else if (f === 'ping_state') {
            if (!formats.length || !range) r.ping_state = isDown(d.name, now) ? 'down' : 'up';
            else {
              const [a, b] = range; const dn = downIn(d.name, a, b); const inUp = states.includes('up');
              const o = {};
              for (const fm of formats) {
                if (fm === 'avl_outTime') o.avl_outTime = inUp ? dn : (b - a) - dn;
                else if (fm === 'avl_inTime') o.avl_inTime = inUp ? (b - a) - dn : dn;
                else if (fm === 'avl_inPercent') o.avl_inPercent = Number((100 * (inUp ? (b - a - dn) : dn) / (b - a)).toFixed(4));
                else if (fm === 'avl_outPercent') o.avl_outPercent = Number((100 * (inUp ? dn : (b - a - dn)) / (b - a)).toFixed(4));
                else if (fm === 'state') o.state = isDown(d.name, Math.min(b, now)) ? 'down' : 'up';
              }
              r.ping_state = o;
            }
          }
        }
        return r;
      });
      return send(200, envelope('cdt_device', out, total));
    }
    if (resource === 'event_record') {
      let rows = events;
      const ev = isFilter(q.get('event_filter')); if (ev) rows = rows.filter((e) => e.event === ev);
      const st = isFilter(q.get('state_filter')); if (st) rows = rows.filter((e) => e.state === st);
      const range = parseRange(q.get('time_timefilter'), now);
      if (range) rows = rows.filter((e) => e.time >= range[0] && e.time < range[1]);
      const total = rows.length;
      const out = page(rows).map((e) => Object.fromEntries(fields.map((f) => [f, e[f] ?? null])));
      return send(200, envelope('event_record', out, total));
    }
    return send(200, envelope(resource, [], 0));
  });
  return { server, now };
}

if (process.argv[1] && process.argv[1].endsWith('statseeker-sim.js')) {
  const port = Number(process.env.PORT || 8765);
  const { server } = createSim({ estateDir: path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'estate') });
  server.listen(port, '127.0.0.1', () => console.log(`simulated Statseeker on http://127.0.0.1:${port} (user api, password statseeker)`));
}
