const STATUSES = ['Idée', 'En préparation', 'En cours', 'En pause', 'Terminé', 'Archivé'];
const FIELDS = {description: 'Présentation', category: 'Catégorie', keywords: 'Mots-clés', goals: 'Objectifs', context: 'Contexte', decisions: 'Décisions importantes',
  rules: 'Consignes permanentes', preferences: 'Préférences de travail', keep: 'À ne pas modifier', todo: 'Points à résoudre', progress: 'Dernières avancées', roles: 'IA et rôles (recherche, rédaction, code…)'};
const stamp = () => new Date().toISOString().slice(0, 19).replace(/:/g, '-');
function save(blob, name) { const a = h('a', {href: url(blob), download: name}); document.body.append(a); a.click(); a.remove(); }
const passport = (name, d) => `# Passeport : ${name}\n\nStatut : ${d.status || STATUSES[0]}\n\n` + Object.entries(FIELDS).map(([k, l]) => `## ${l}\n${d[k] || 'Non renseigné'}\n`).join('\n');
const transcript = c => `# ${c.title}\nIA : ${c.ia}, ${day(c.created)}\n\n` + messages(JSON.parse(c.json)).map(m => `## ${m.role}, ${day(m.date)}${m.alt ? ' (branche alternative)' : ''}\n${m.text}${m.refs.length ? '\nPièces : ' + m.refs.join(', ') : ''}\n`).join('\n');

async function allProjects() {
  const [saved, convs] = await Promise.all([DB.all('projects'), DB.all('conversations')]);
  const map = new Map(saved.map(p => [p.id, p]));
  convs.forEach(c => c.project && !map.has(c.project) && map.set(c.project, {id: c.project, data: {}, versions: []}));
  return {list: [...map.values()], convs};
}

async function projects() {
  const {list, convs} = await allProjects();
  const name = h('input', {placeholder: 'Nom du nouveau projet'});
  main.replaceChildren(h('h1', {}, 'Mes projets'), h('div', {className: 'row'}, name, h('button', {onclick: async () => {
    const id = name.value.trim(); if (!id) return;
    const p = list.find(x => x.id === id) || {id, data: {}, versions: [], created: Date.now()};
    await DB.put('projects', p); project(p, convs);
  }}, 'Créer')), ...list.map(p => h('button', {className: 'item', onclick: () => project(p, convs)}, p.id, h('br'), h('small', {}, `${p.data.status || STATUSES[0]}, ${convs.filter(c => c.project === p.id).length} conversation(s)`))));
}

function project(p, convs) {
  const status = h('select', {ariaLabel: 'Statut'}, STATUSES.map(s => h('option', {}, s))); status.value = p.data.status || STATUSES[0];
  const inputs = Object.entries(FIELDS).map(([k, l]) => [k, h('textarea', {rows: 3, value: p.data[k] || ''}), l]);
  const note = h('input', {placeholder: 'Ce qui change'}), ia = h('input', {placeholder: 'IA responsable (facultatif)'});
  const boxes = convs.map(c => h('input', {type: 'checkbox', checked: c.project === p.id, value: c.id}));
  const chosen = () => convs.filter((c, i) => boxes[i].checked);
  const commit = async () => {
    p.data = {status: status.value, ...Object.fromEntries(inputs.map(([k, e]) => [k, e.value]))};
    for (const [i, c] of convs.entries()) {
      if (boxes[i].checked === (c.project === p.id)) continue;
      c.project = boxes[i].checked ? p.id : ''; await DB.put('conversations', c);
    }
    const files = await DB.all('files'), own = chosen();
    p.updated = Date.now();
    p.versions.push({date: p.updated, note: note.value || 'Mise à jour', ia: ia.value, data: p.data, convs: own.map(c => c.id),
      files: files.filter(f => own.some(c => c.refs.some(r => f.fids.includes(r)) || f.manual?.includes(c.id))).map(f => f.id)});
    await DB.put('projects', p);
    if (localStorage.autoBackup) await backup();
    alert('Version enregistrée.'); project(p, convs);
  };
  main.replaceChildren(h('button', {onclick: () => show('Mes projets')}, 'Retour'), h('h1', {}, p.id), status,
    ...inputs.map(([k, e, l]) => h('label', {className: 'item'}, l, h('br'), e)),
    h('h2', {}, 'Conversations du projet'), ...convs.map((c, i) => h('label', {className: 'item'}, boxes[i], ` ${c.title} (${c.ia})`)),
    h('div', {className: 'row'}, note, ia, h('button', {className: 'on', onclick: commit}, 'Enregistrer une version')),
    h('div', {className: 'row'}, h('button', {onclick: () => archive(p.id + '-continuite', chosen(), [p])}, 'Dossier de continuité (cases cochées)'),
      h('button', {onclick: () => save(new Blob([passport(p.id, p.data)]), 'passeport.md')}, 'Passeport seul')));
}

async function history() {
  const {list, convs} = await allProjects();
  main.replaceChildren(h('h1', {}, 'Historique et versions'), ...list.flatMap(p => [h('h2', {}, p.id), ...p.versions.map((v, i) => {
    const prev = p.versions[i - 1]?.data || {};
    const diff = Object.entries({status: 'Statut', ...FIELDS}).filter(([k]) => (prev[k] || '') !== (v.data[k] || ''));
    return h('details', {className: 'card'}, h('summary', {}, `${new Date(v.date).toLocaleString('fr-FR')} : ${v.note}${v.ia ? ' (' + v.ia + ')' : ''}`),
      h('small', {}, `Conversations : ${convs.filter(c => v.convs.includes(c.id)).map(c => c.title).join(', ') || 'aucune'}. Fichiers : ${v.files.length}.`),
      diff.map(([k, l]) => h('p', {className: 'msg'}, h('b', {}, l), `\nAvant : ${prev[k] || '(vide)'}\nAprès : ${v.data[k] || '(vide)'}`)),
      h('button', {onclick: async () => {
        p.data = v.data; p.versions.push({...v, date: Date.now(), note: 'Restauration : ' + v.note}); await DB.put('projects', p); history();
      }}, 'Restaurer ce passeport'));
  }).reverse()]));
}

async function ais() {
  const {convs} = await allProjects();
  const names = [...new Set(['ChatGPT', 'Gemini', 'Claude', 'Copilot', 'Vibe', ...convs.map(c => c.ia)])];
  main.replaceChildren(h('h1', {}, 'Intelligences artificielles'), ...names.map(n => {
    const own = convs.filter(c => c.ia === n);
    return h('details', {className: 'card'}, h('summary', {}, `${n} : ${own.length} conversation(s)`), own.map(c => h('button', {className: 'item', onclick: () => open(c)}, c.title)));
  }));
}
