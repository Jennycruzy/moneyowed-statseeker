// Statseeker REST API v2.1 client: token login, paged GETs, and the two reads the claim engine needs.
// Every response is kept as received (this.responses), so a run can be rechecked later with no server.
export class Statseeker {
  constructor({ url, user, password, fetchImpl = fetch, pageSize = 1000 }) {
    this.url = url.replace(/\/$/, ''); this.user = user; this.password = password; this.fetch = fetchImpl; this.pageSize = pageSize;
    this.token = null; this.responses = [];
  }

  async login() {
    const r = await this.fetch(`${this.url}/ss-auth`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ user: this.user, password: this.password }).toString() });
    if (!r.ok) throw new Error(`Statseeker login failed: HTTP ${r.status}`);
    this.token = (await r.json()).access_token;
    if (!this.token) throw new Error('Statseeker login returned no access_token');
  }

  // GET /api/v2.1/<resource>/ with paging (limit/offset) until data_total rows are read
  async get(resource, params = {}) {
    if (!this.token) await this.login();
    const rows = [];
    for (let offset = 0; ; offset += this.pageSize) {
      const qs = new URLSearchParams({ ...params, links: 'none', limit: String(this.pageSize), offset: String(offset) });
      const path = `/api/v2.1/${resource}/?${qs}`;
      const r = await this.fetch(`${this.url}${path}`, { headers: { authorization: `Bearer ${this.token}`, accept: 'application/json' } });
      if (!r.ok) throw new Error(`Statseeker ${resource}: HTTP ${r.status}`);
      const body = await r.json();
      this.responses.push({ path, body });
      const obj = body?.data?.objects?.[0];
      if (!body?.data?.success || !obj) throw new Error(`Statseeker ${resource}: ${body?.data?.errmsg || 'no objects in the response'}`);
      rows.push(...obj.data);
      if (rows.length >= obj.data_total || obj.data.length === 0) return rows;
    }
  }

  devices() { return this.get('cdt_device', { fields: 'id,name,ipaddress,sysLocation,ping_state' }); }

  // ping up/down transitions in [from, to) (epoch seconds)
  pingEvents(from, to) {
    return this.get('event_record', { fields: 'id,time,device,deviceid,event,state,delta', event_filter: 'IS("ping_state")', time_timefilter: `range = ${from} to ${to}` });
  }

  // Statseeker's own figure: seconds each device was not "up" in [from, to)
  availability(from, to) {
    return this.get('cdt_device', { fields: 'id,name,ping_state', ping_state_formats: 'avl_outTime,avl_inPercent', ping_state_states: 'up', ping_state_timefilter: `range = ${from} to ${to}` });
  }

  downNow() { return this.get('cdt_device', { fields: 'id,name,ping_state', ping_state_filter: "IS('down')" }); }
}

// The same reads from responses saved by an earlier run, for an offline recheck.
export class SavedStatseeker {
  constructor(responses) { this.byPath = new Map(); for (const r of responses) this.byPath.set(r.path, [...(this.byPath.get(r.path) || []), r.body]); this.responses = responses; }
  async get(resource, params = {}) {
    const rows = [];
    for (let offset = 0; ; offset += 1000) {
      const path = `/api/v2.1/${resource}/?${new URLSearchParams({ ...params, links: 'none', limit: '1000', offset: String(offset) })}`;
      const body = this.byPath.get(path)?.[0];
      if (!body) throw new Error(`no saved response for ${path}`);
      const obj = body.data.objects[0];
      rows.push(...obj.data);
      if (rows.length >= obj.data_total || obj.data.length === 0) return rows;
    }
  }
}
for (const m of ['devices', 'pingEvents', 'availability', 'downNow']) SavedStatseeker.prototype[m] = Statseeker.prototype[m];
