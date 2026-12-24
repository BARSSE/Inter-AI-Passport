const COLORS = {ia: '#8e44ad', projet: '#c0392b', conversation: '#2471a3', image: '#1e8449', document: '#b9770e', source: '#7f8c8d'};
const openNodes = new Set();

async function graph() {
  const [convs, files, recs] = await Promise.all(['conversations', 'files', 'images'].map(s => DB.all(s)));
  const view = h('select', {ariaLabel: 'Vue'}, ['Globale', 'Par projet', 'Par conversation', 'Par IA', 'Chronologique', 'Par ressource', 'Ressources orphelines'].map(v => h('option', {}, v)));
  const pick = h('select', {ariaLabel: 'Élément'}), q = h('input', {type: 'search', placeholder: 'Chercher dans la carte'});
  const from = h('input', {type: 'date', ariaLabel: 'Depuis'}), to = h('input', {type: 'date', ariaLabel: "Jusqu'au"});
  const types = Object.keys(COLORS).map(t => h('input', {type: 'checkbox', checked: true, value: t}));
  const stage = h('div', {className: 'card'}), panel = h('div');
  const svg = (tag, a) => { const e = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const k in a) e.setAttribute(k, a[k]); return e; };
  const links = c => files.flatMap(f => {
    const status = c.refs.some(r => f.fids.includes(r)) || recs.some(r => r.fileId === f.id && r.conv === c.id) ? 'confirmée'
      : f.manual?.includes(c.id) ? 'manuelle' : f.name.length > 8 && !f.name.endsWith('.json') && c.search.includes(norm(f.name)) ? 'probable' : null;
    return status ? [{f, status}] : [];
  });
  const L = new Map(convs.map(c => [c.id, links(c)])), linked = new Set([...L.values()].flat().map(x => x.f.id));
  const fnode = (f, status) => ({id: 'f' + f.id, type: f.mime.startsWith('image/') ? 'image' : 'document', label: f.name, f, status});
  const cnode = c => ({id: 'c' + c.id, type: 'conversation', label: c.title, c, date: c.created, kids: [
    ...L.get(c.id).map(x => fnode(x.f, x.status)),
    ...messages(JSON.parse(c.json)).flatMap(m => m.urls).map(u => ({id: 's' + u.url, type: 'source', label: host(u.url), url: u.url, status: 'confirmée'}))]});
  const group = (list, key, type, fallback) => [...new Set(list.map(c => c[key] || fallback))].map(v =>
    ({id: type + v, type, label: v, kids: list.filter(c => (c[key] || fallback) === v).map(cnode)}));
  function roots() {
    const v = view.value;
    if (v === 'Ressources orphelines') return files.filter(f => !linked.has(f.id)).map(f => fnode(f, 'inconnue'));
    if (v === 'Par ressource') return files.filter(f => f.id === pick.value).map(f => ({...fnode(f), kids: convs.flatMap(c => L.get(c.id).filter(x => x.f.id === f.id).map(x => ({...cnode(c), kids: [], status: x.status})))}));
    if (v === 'Par conversation') return convs.filter(c => c.id === pick.value).map(cnode);
    if (v === 'Chronologique') return [...convs].sort((a, b) => a.created - b.created).map(c => ({...cnode(c), label: `${day(c.created)} ${c.title}`}));
    if (v === 'Par IA') return group(convs, 'ia', 'ia', 'IA inconnue');
    const g = group(convs, 'project', 'projet', 'Sans projet');
    return v === 'Par projet' ? g.filter(n => n.label === pick.value) : g;
  }
  function draw() {
    const on = new Set(types.filter(t => t.checked).map(t => t.value)), term = norm(q.value);
    const lo = from.value ? new Date(from.value) / 1000 : 0, hi = to.value ? new Date(to.value) / 1000 + 86400 : Infinity;
    const rows = [];
    const walk = (n, depth, parent) => {
      if (rows.length >= 400 || (n.date && (n.date < lo || n.date > hi))) return;
      const hit = !term || norm(n.label + ' ' + (n.url || '')).includes(term);
      const below = n.kids?.some(k => norm(k.label + (k.kids || []).map(x => x.label)).includes(term));
      if (term && !hit && !below) return;
      let me = parent;
      if (on.has(n.type)) { me = {n, x: 16 + depth * 36, y: 20 + rows.length * 34, parent}; rows.push(me); }
      if (!on.has(n.type) || openNodes.has(n.id) || term || ['Par projet', 'Par conversation', 'Par ressource'].includes(view.value) && depth === 0)
        n.kids?.forEach(k => walk(k, depth + 1, me));
    };
    roots().forEach(n => walk(n, 0));
    let box = [0, 0, 360, Math.max(200, Math.min(520, rows.length * 34 + 20))];
    const s = svg('svg', {width: '100%', height: box[3], style: ''});
    s.classList.add('map');
    const apply = () => s.setAttribute('viewBox', box.join(' '));
    const zoom = k => { box = [box[0], box[1], box[2] * k, box[3] * k]; apply(); };
    for (const r of rows) if (r.parent) s.append(svg('path', {d: `M${r.parent.x} ${r.parent.y}V${r.y}H${r.x}`, fill: 'none', stroke: 'currentColor',
      'stroke-dasharray': {probable: '6 4', manuelle: '2 3'}[r.n.status] || 'none'}));
    for (const r of rows) {
      const g = svg('g', {tabindex: 0, role: 'button'}), text = svg('text', {x: r.x + 14, y: r.y + 5, fill: 'currentColor'});
      text.textContent = `${r.n.kids?.length ? (openNodes.has(r.n.id) ? '− ' : '+ ') : ''}${r.n.label.slice(0, 40)}${['probable', 'manuelle', 'inconnue'].includes(r.n.status) ? ' (' + r.n.status + ')' : ''}`;
      g.append(svg('circle', {cx: r.x, cy: r.y, r: 8, fill: COLORS[r.n.type]}), text);
      g.onclick = g.onkeydown = e => { if (e.key && e.key !== 'Enter') return; openNodes.has(r.n.id) ? openNodes.delete(r.n.id) : openNodes.add(r.n.id); detail(r.n); draw(); };
      s.append(g);
    }
    let last;
    s.onpointerdown = e => last = [e.clientX, e.clientY];
    s.onpointermove = e => { if (!last || !e.buttons) return; const k = box[2] / s.clientWidth; box[0] -= (e.clientX - last[0]) * k; box[1] -= (e.clientY - last[1]) * k; last = [e.clientX, e.clientY]; apply(); };
    apply();
    stage.replaceChildren(h('div', {className: 'row'}, h('button', {onclick: () => zoom(.8)}, 'Zoom +'), h('button', {onclick: () => zoom(1.25)}, 'Zoom −')), s,
      h('small', {}, rows.length >= 400 ? 'Affichage limité à 400 éléments : filtrez.' : 'Trait plein : confirmée. Tirets : probable. Points : manuelle.'));
  }
  function detail(n) {
    panel.replaceChildren();
    if (n.c) panel.append(h('button', {onclick: () => open(n.c)}, 'Ouvrir la conversation'));
    if (n.url) panel.append(h('a', {href: n.url, target: '_blank', rel: 'noopener noreferrer'}, n.url));
    if (!n.f) return;
    const target = h('select', {ariaLabel: 'Conversation'}, convs.map(c => h('option', {value: c.id}, c.title)));
    const set = add => { n.f.manual = (n.f.manual || []).filter(x => x !== target.value); if (add) n.f.manual.push(target.value); DB.put('files', n.f).then(graph); };
    panel.append(preview(n.f), h('div', {className: 'row'}, target, h('button', {onclick: () => set(true)}, 'Associer ou confirmer'), h('button', {onclick: () => set(false)}, 'Retirer le lien manuel')));
  }
  const fill = () => {
    const v = view.value, o = v === 'Par projet' ? [...new Set(convs.map(c => c.project || 'Sans projet'))].map(p => [p, p])
      : v === 'Par conversation' ? convs.map(c => [c.id, c.title]) : v === 'Par ressource' ? files.map(f => [f.id, f.name]) : [];
    pick.hidden = !o.length; pick.replaceChildren(...o.map(([value, t]) => h('option', {value}, t)));
  };
  view.onchange = () => { fill(); draw(); };
  [pick, from, to, ...types].forEach(e => e.onchange = draw); q.oninput = draw;
  main.replaceChildren(h('h1', {}, 'Cartographie'), h('div', {className: 'row'}, view, pick, q, from, to),
    h('div', {className: 'row'}, types.map(t => h('label', {style: ''}, t, ' ' + t.value))), stage, panel);
  fill(); draw();
}
