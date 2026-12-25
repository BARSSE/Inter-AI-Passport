// Sans liste : sauvegarde intégrale. Avec liste : dossier de continuité
async function archive(label, convs, projs) {
  const full = !convs;
  const [allC, files, images, allP] = await Promise.all(['conversations', 'files', 'images', 'projects'].map(s => DB.all(s)));
  convs ||= allC; projs ||= allP;
  const ids = new Set(convs.map(c => c.id)), refs = new Set(convs.flatMap(c => c.refs));
  const imgs = images.filter(r => full || ids.has(r.conv));
  const keep = files.filter(f => full || f.fids.some(x => refs.has(x)) || f.manual?.some(x => ids.has(x)) || imgs.some(r => r.fileId === f.id));
  const found = new Set(keep.flatMap(f => f.fids));
  const missing = [...refs].filter(r => !found.has(r));
  const external = [...new Set(convs.flatMap(c => messages(JSON.parse(c.json)).flatMap(m => m.urls.map(u => u.url))))].filter(u => !imgs.some(r => r.id === u && r.fileId));
  const zip = new JSZip();
  zip.file('LISEZMOI.md', `# ${full ? 'Archive intégrale' : 'Dossier de continuité'}\n\n${missing.length || external.length ? 'INCOMPLÈTE' : 'Aucun manque détecté'} : ${missing.length} fichier(s) absent(s), ${external.length} lien(s) non archivé(s).\n\n` + [...missing, ...external].join('\n'));
  zip.file('data.json', JSON.stringify({format: 'inter-ai-passport', conversations: convs, images: imgs, projects: projs, files: keep.map(({blob, ...meta}) => meta)}));
  projs.forEach((p, i) => zip.file(`passeports/${i + 1}.md`, passport(p.id, p.data)));
  convs.forEach((c, i) => {
    const text = transcript(c), n = `conversations/${i + 1}`;
    zip.file(n + '.md', text); zip.file(n + '.txt', text); zip.file(n + '.original.json', c.json);
    zip.file(n + '.html', `<!doctype html><meta charset="utf-8"><pre style="white-space:pre-wrap">${text.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</pre>`);
  });
  keep.forEach(f => { zip.file('files/' + f.id, f.blob); zip.file(`ressources/${f.id.slice(0, 8)}-${f.name.replace(/[\\/]/g, '_')}`, f.blob); });
  const blob = await zip.generateAsync({type: 'blob'}), name = `${label.replace(/[^\p{L}\p{N}-]+/gu, '_')}-${stamp()}.zip`;
  save(blob, name);
  localStorage.archives = JSON.stringify([...JSON.parse(localStorage.archives || '[]'), {name, size: blob.size}]);
}
const backup = () => archive('sauvegarde-integrale');

async function restore(file) {
  const zip = await JSZip.loadAsync(file), data = JSON.parse(await zip.file('data.json').async('string'));
  if (data.format !== 'inter-ai-passport') throw new Error('ce n’est pas une archive Inter-AI Passport');
  for (const s of ['conversations', 'images']) for (const x of data[s]) if (!await DB.get(s, x.id)) await DB.put(s, x);
  for (const p of data.projects) {
    const old = await DB.get('projects', p.id);
    if (old) old.versions = [...old.versions, ...p.versions.filter(v => !old.versions.some(o => o.date === v.date))].sort((a, b) => a.date - b.date);
    await DB.put('projects', old || p);
  }
  for (const f of data.files) {
    const bytes = await zip.file('files/' + f.id).async('uint8array');
    const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(x => x.toString(16).padStart(2, '0')).join('');
    if (hash !== f.id) throw new Error('fichier altéré : ' + f.name);
    const old = await DB.get('files', hash), type = sniff(bytes, f.name), join = k => [...new Set([...(old?.[k] || []), ...(f[k] || [])])];
    await DB.put('files', {...f, ...old, ...type, fids: join('fids'), manual: join('manual'), blob: old?.blob || new Blob([bytes], {type: type.mime})});
  }
}

function archives() {
  const input = h('input', {type: 'file', accept: '.zip'});
  input.onchange = () => restore(input.files[0]).then(() => alert('Restauration terminée. L’existant a été conservé.')).catch(e => alert('Restauration interrompue : ' + e.message));
  const auto = h('input', {type: 'checkbox', checked: !!localStorage.autoBackup, onchange: () => auto.checked ? localStorage.autoBackup = '1' : delete localStorage.autoBackup});
  const ia = h('select', {ariaLabel: 'IA'}, ['Gemini', 'Copilot', 'Vibe', 'Claude', 'ChatGPT', 'Autre'].map(n => h('option', {}, n)));
  const title = h('input', {placeholder: 'Titre'}), text = h('textarea', {rows: 6, placeholder: 'Collez ici la conversation'});
  main.replaceChildren(h('h1', {}, 'Archives et exports'), h('button', {className: 'on', onclick: () => backup().then(archives)}, 'Télécharger tout (ZIP)'),
    h('label', {className: 'item'}, auto, ' Télécharger une archive à chaque version de projet'),
    h('label', {className: 'item'}, 'Restaurer une archive : ', input),
    ...JSON.parse(localStorage.archives || '[]').reverse().map(a => h('small', {className: 'item'}, `${a.name}, ${(a.size / 1e6).toFixed(1)} Mo`)),
    h('h2', {}, 'Ajouter une conversation d’une autre IA'), h('div', {className: 'row'}, ia, title), text,
    h('button', {onclick: async () => {
      if (!text.value.trim()) return;
      const raw = {id: crypto.randomUUID(), ia: ia.value, title: title.value || 'Sans titre', create_time: Date.now() / 1000, pasted: text.value};
      await saveImport({entries: [], errors: []}, [raw], () => {}); alert('Conversation ajoutée.'); text.value = '';
    }}, 'Ajouter'));
}
