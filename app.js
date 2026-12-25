const $ = s => document.querySelector(s), main = $('#main');
function h(tag, props = {}, ...kids) {
  const el = Object.assign(document.createElement(tag), props);
  el.append(...kids.flat().filter(k => k != null && k !== false)); return el;
}
const day = t => t ? new Date(t * 1000).toLocaleDateString('fr-FR') : 'date inconnue';
let urls = [];
const url = blob => { const u = URL.createObjectURL(blob); urls.push(u); return u; };
const dl = (blob, name) => h('a', {className: 'btn', href: url(blob), download: name}, 'Télécharger');

function preview(f) {
  const box = h('div', {className: 'card'}, h('b', {}, f.name), h('br'),
    h('small', {}, `${f.format}, ${(f.size / 1024).toFixed(1)} Ko, ${f.zip}`), h('br'));
  const kind = f.mime.split('/')[0];
  if (kind === 'image') box.append(h('img', {src: url(f.blob), alt: f.name, loading: 'lazy', onclick: e => zoomImage(e.target.src)}));
  if (kind === 'audio' || kind === 'video') box.append(h(kind, {src: url(f.blob), controls: true}));
  if (kind === 'text') { const p = h('pre', {style: ''}); p.className = 'msg'; f.blob.slice(0, 600).text().then(t => p.textContent = t); box.append(p); }
  if (f.format === 'pdf') box.append(h('a', {className: 'btn', href: url(f.blob), target: '_blank'}, 'Ouvrir'), ' ');
  box.append(dl(f.blob, f.name)); return box;
}

function zoomImage(src) {
  const img = h('img', {src, onclick: () => img.classList.toggle('big')}), d = h('dialog', {onclose: () => d.remove()});
  d.append(h('button', {onclick: () => d.close()}, 'Fermer'), h('p', {}, 'Touchez l’image pour zoomer.'), img);
  document.body.append(d); d.showModal();
}

async function dashboard() {
  const [c, f] = await Promise.all([DB.all('conversations'), DB.all('files')]);
  const ids = new Set(f.flatMap(x => x.fids)), missing = new Set(c.flatMap(x => x.refs).filter(r => !ids.has(r)));
  const input = h('input', {type: 'file', accept: '.zip,application/zip', multiple: true});
  const status = h('div', {role: 'status'});
  const say = t => status.textContent = t;
  input.onchange = async () => {
    const big = [...input.files].reduce((s, x) => s + x.size, 0) > 5e8;
    if (big && !confirm('Plus de 500 Mo : un téléphone risque de manquer de mémoire. Continuer ?')) return;
    const found = await readZips([...input.files], say);
    const boxes = found.convs.map((r, i) => h('input', {type: 'checkbox', checked: true, value: i}));
    const go = h('button', {className: 'on'}, 'Importer la sélection');
    go.onclick = async () => {
      go.disabled = true;
      const result = await saveImport(found, boxes.filter(b => b.checked).map(b => found.convs[b.value]), say);
      status.replaceChildren(result, ...found.errors.map(e => h('div', {className: 'miss'}, e)), h('button', {onclick: () => show('Tableau de bord')}, 'Actualiser'));
    };
    status.replaceChildren(h('p', {}, `${found.convs.length} conversation(s), ${found.entries.length} autre(s) fichier(s), tous conservés.`),
      h('button', {onclick: () => boxes.forEach(b => b.checked = !b.checked)}, 'Inverser la sélection'),
      ...found.convs.map((r, i) => h('label', {className: 'item'}, boxes[i], ` ${r.title || r.name || 'Sans titre'} (${day(r.create_time ?? Date.parse(r.created_at) / 1000)})`)), go);
  };
  main.replaceChildren(h('h1', {}, 'Tableau de bord'),
    h('div', {className: 'grid'}, [['Conversations', c.length], ['Fichiers', f.length], ['Références sans fichier', missing.size], ['Projets', new Set(c.map(x => x.project).filter(Boolean)).size]]
      .map(([l, v]) => h('div', {className: 'card stat'}, h('b', {}, String(v)), l))),
    h('h2', {}, 'Importer un export ChatGPT ou Claude (ZIP)'), input, status);
}

async function conversations() {
  const all = (await DB.all('conversations')).sort((a, b) => b.created - a.created);
  const q = h('input', {type: 'search', placeholder: 'Mot ou expression'}), from = h('input', {type: 'date', ariaLabel: 'Depuis'}), to = h('input', {type: 'date', ariaLabel: "Jusqu'au"});
  const proj = h('select', {ariaLabel: 'Projet'}, h('option', {value: ''}, 'Tous les projets'), [...new Set(all.map(c => c.project).filter(Boolean))].map(p => h('option', {}, p)));
  const ai = h('select', {ariaLabel: 'IA'}, h('option', {value: ''}, 'Toutes les IA'), [...new Set(all.map(c => c.ia))].map(n => h('option', {}, n)));
  const att = h('input', {type: 'checkbox'}), list = h('div');
  let max = 100;
  const draw = () => {
    const res = all.filter(c => c.search.includes(norm(q.value)) && (!proj.value || c.project === proj.value) && (!ai.value || c.ia === ai.value) && (!att.checked || c.refs.length)
      && (!from.value || c.created >= new Date(from.value + 'T00:00') / 1000) && (!to.value || c.created <= new Date(to.value + 'T23:59:59') / 1000));
    list.replaceChildren(h('p', {}, `${res.length} résultat(s)`), ...res.slice(0, max).map(c =>
      h('button', {className: 'item', onclick: () => open(c)}, h('b', {}, c.title), h('br'), h('small', {}, `${c.ia}, ${day(c.created)}${c.version ? ', autre version' : ''}${c.project ? ', ' + c.project : ''}`))),
      res.length > max ? h('button', {onclick: () => { max += 100; draw(); }}, 'Afficher plus') : '');
  };
  [q, from, to, proj, ai, att].forEach(e => e.oninput = draw);
  main.replaceChildren(h('h1', {}, 'Conversations'), h('div', {className: 'row'}, q, proj, ai, from, to, h('label', {}, att, ' avec pièces jointes')), list);
  draw();
}

async function open(c) {
  const raw = JSON.parse(c.json), byId = new Map();
  const files = await DB.all('files'), F = new Map(files.map(f => [f.id, f])), R = new Map((await DB.all('images')).map(r => [r.id, r]));
  files.forEach(f => f.fids.forEach(i => byId.set(i, f)));
  const project = h('input', {value: c.project, placeholder: 'Projet associé'});
  project.onchange = () => { c.project = project.value.trim(); DB.put('conversations', c); };
  main.replaceChildren(h('button', {onclick: () => show('Conversations')}, 'Retour'), h('h1', {}, c.title),
    h('div', {className: 'row'}, project, dl(new Blob([c.json], {type: 'application/json'}), 'conversation.json')),
    ...messages(raw).map((m, i) => h('article', {className: `card msg ${m.role}${m.alt ? ' alt' : ''}`},
      h('small', {}, `${m.role === 'user' ? 'Vous' : m.role}, ${day(m.date)}${m.alt ? ', branche alternative' : ''}`), h('div', {}, m.text),
      m.refs.map(r => byId.has(r) ? [byId.get(r).later ? h('small', {}, 'Copie ajoutée après l’export') : null, preview(byId.get(r))]
        : h('div', {className: 'miss'}, `Fichier référencé mais absent : ${r}`, h('br'), picker(f => storeImage(f, f.name, {origin: 'import manuel', fids: [r]}).then(() => open(c))))),
      m.urls.map(u => imageCard(u, R.get(u.url), F.get(R.get(u.url)?.fileId), {conv: c.id, message: i, project: c.project}, () => open(c))))));
}

async function library() {
  const [f, c] = await Promise.all([DB.all('files'), DB.all('conversations')]);
  const q = h('input', {type: 'search', placeholder: 'Nom ou format'}), box = h('div', {className: 'grid'}), more = h('button', {}, 'Afficher plus');
  const mode = h('button', {onclick: () => box.classList.toggle('grid')}, 'Grille ou liste');
  let max = 40;
  const draw = () => {
    const res = f.filter(x => norm(x.name + ' ' + x.format).includes(norm(q.value)));
    more.hidden = res.length <= max;
    box.replaceChildren(...res.slice(0, max).map(x => {
      const el = preview(x), links = c.filter(k => k.refs.some(r => x.fids.includes(r)));
      el.append(h('div', {}, links.length ? links.map(k => h('button', {className: 'item', onclick: () => open(k)}, 'Lien confirmé : ' + k.title)) : h('small', {}, 'Association inconnue')));
      return el;
    }));
  };
  q.oninput = draw; more.onclick = () => { max += 40; draw(); };
  main.replaceChildren(h('h1', {}, 'Bibliothèque'), h('div', {className: 'row'}, q, mode), box, more); draw();
}

const pages = {'Tableau de bord': dashboard, 'Mes projets': projects, 'Conversations': conversations, 'Cartographie': graph, 'Images': gallery, 'Bibliothèque': library,
  'Intelligences artificielles': ais, 'Historique': history, 'Archives et exports': archives,
  'Paramètres': () => main.replaceChildren(h('h1', {}, 'Paramètres'), h('p', {}, 'Vos données restent dans ce navigateur. Gardez précieusement vos ZIP d’origine : et téléchargez régulièrement une archive intégrale.'),
    h('button', {onclick: async () => alert(await navigator.storage?.persist?.() ? 'Stockage protégé.' : 'Le navigateur n’a pas accordé la protection.')}, 'Protéger le stockage'))};
function show(name) {
  urls.forEach(URL.revokeObjectURL); urls = [];
  [...$('#nav').children].forEach(b => b.classList.toggle('on', b.textContent === name));
  Promise.resolve(pages[name]()).catch(e => main.textContent = 'Erreur : ' + e.message);
}
for (const [name, p] of Object.entries(pages)) $('#nav').append(h('button', {disabled: typeof p === 'number', title: typeof p === 'number' ? 'Phase ' + p : '', onclick: () => show(name)}, name));
const theme = t => { document.documentElement.dataset.theme = t; try { localStorage.theme = t; } catch {} };
try { theme(localStorage.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')); } catch {}
$('#theme').onclick = () => theme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
show('Tableau de bord');
