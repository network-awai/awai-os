// Browser-local file import. No service request or execution authority.
const pin = p => p && /^[\w.-]+\/[\w.-]+$/.test(p.repository)
  && /^[a-f0-9]{40}$/.test(p.commit) && /^sha256-tree:[a-f0-9]{64}$/.test(p.checksum);
const short = (s, n) => typeof s === 'string' ? s.trim().slice(0, n) : '';

function importOrcaDirectory(state, directory) {
  const profile = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,95}$/;
  const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
  const { host, bots } = directory;
  if (typeof host !== 'string' || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(host)
      || !Array.isArray(bots) || !bots.length || bots.length > 10000) return {error: 'bad-fleet'};

  const circleId = `orca-host:${host}`;
  const circle = {id: circleId, name: `Orca · ${host}`, purpose: 'Orca', parentId: null};
  const currentCircle = state.circles.find(row => row.id === circleId);
  if ((currentCircle && JSON.stringify(currentCircle) !== JSON.stringify(circle))
      || state.circles.some(row => row.name === circle.name && row.id !== circleId)) {
    return {error: 'fleet-conflict'};
  }

  const existing = new Map(state.bots.map(bot => [bot.id, bot]));
  const added = [];
  const identifiers = new Set();
  const profiles = new Set();
  for (const raw of bots) {
    if (!raw || typeof raw.id !== 'string' || !uuid.test(raw.id) || identifiers.has(raw.id)
        || typeof raw.name !== 'string' || !raw.name || raw.name !== short(raw.name, 80)
        || typeof raw.profile !== 'string' || !profile.test(raw.profile) || profiles.has(raw.profile)
        || typeof raw.agent !== 'string' || !profile.test(raw.agent)) return {error: 'bad-fleet'};
    identifiers.add(raw.id);
    profiles.add(raw.profile);

    const row = {
      id: `orca:${raw.id}`, name: raw.name, purpose: 'Orca', skills: [],
      circleIds: [circleId], roleIds: [], approval: 'ask',
      orca: {host, id: raw.id, profile: raw.profile, agent: raw.agent},
    };
    const current = existing.get(row.id);
    if (current) {
      if (JSON.stringify(current) !== JSON.stringify(row)) return {error: 'fleet-conflict'};
    } else {
      if (state.bots.some(bot => bot.id === raw.id)) return {error: 'fleet-conflict'};
      added.push(row);
    }
  }

  return {state: {
    ...state, circles: currentCircle ? state.circles : [...state.circles, circle],
    bots: [...state.bots, ...added],
  }, source: 'orca'};
}

export function importFleet(state, catalog) {
  try {
    if (catalog?.schema === 'awai.orca-bot-directory.v1') return importOrcaDirectory(state, catalog);
    if (catalog?.schema !== 'awai.bot-fleet.v1' || !/^[a-f0-9]{40}$/.test(catalog['registry-revision'])) throw Error();
    const org = catalog.organization;
    if (![org?.circles, org?.roles, org?.bots].every(Array.isArray)
        || org.bots.length > 10000 || org.circles.length > 10000 || org.roles.length > 10000) throw Error();
    const circles = org.circles.map(c => ({id: c.id, name: short(c.name, 80), purpose: short(c.purpose, 280), parentId: c['parent-id']}));
    const roles = org.roles.map(r => ({id: r.id, name: short(r.name, 80), purpose: short(r.purpose, 280),
      circleId: r['circle-id'], accountabilities: ['Record verified work in Linear'], skills: [],
      metric: 'Verified acceptance units per stated interval', assignee: {kind: 'bot', name: r.assignee?.name}}));
    const bots = org.bots.map(b => {
      if (!pin(b.profile)) throw Error();
      return {id: b.id, name: short(b.name, 80), purpose: short(b.purpose, 280), skills: [],
        circleIds: b['circle-ids'], roleIds: b['role-ids'], approval: 'ask',
        fleet: {registryRevision: catalog['registry-revision'], profile: b.profile,
          linear: b.linear, schedule: b.schedule,
          executionContract: catalog['execution-contract'],
          runtime: {state: 'not-started', grants: [], substrate: 'itonami-distributed',
            adapter: 'awai-node', authority: 'per-occurrence'}}};
    });
    for (const rows of [circles, roles, bots]) {
      if (new Set(rows.map(r => r.id)).size !== rows.length
          || rows.some(r => typeof r.id !== 'string' || !r.name)) throw Error();
    }
    const circleMap = new Map(circles.map(c => [c.id, c]));
    for (const circle of circles) {
      const seen = new Set([circle.id]); let parent = circle.parentId;
      while (parent != null) {
        if (seen.has(parent) || !circleMap.has(parent)) throw Error();
        seen.add(parent); parent = circleMap.get(parent).parentId;
      }
    }
    const roleIds = new Set(roles.map(r => r.id));
    if (roles.some(r => !circleMap.has(r.circleId) || !bots.some(b => b.name === r.assignee.name))
        || bots.some(b => !Array.isArray(b.circleIds) || !Array.isArray(b.roleIds)
          || b.circleIds.some(id => !circleMap.has(id)) || b.roleIds.some(id => !roleIds.has(id)))) throw Error();
    const merged = {...state};
    for (const [key, incoming] of [['circles', circles], ['roles', roles], ['bots', bots]]) {
      const existing = new Map(state[key].map(r => [r.id, r]));
      const added = [];
      for (const row of incoming) {
        if (existing.has(row.id)) {
          if (JSON.stringify(existing.get(row.id)) !== JSON.stringify(row)) return {error: 'fleet-conflict'};
        } else {
          if (state[key].some(r => r.name === row.name)) return {error: 'fleet-conflict'};
          added.push(row);
        }
      }
      merged[key] = [...state[key], ...added];
    }
    return {state: merged};
  } catch { return {error: 'bad-fleet'}; }
}
