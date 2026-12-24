function extUrls(m) {
  const s = JSON.stringify([m.content, m.metadata]), md = [...s.matchAll(/!\[[^\]]*\]\((https?:\/\/[^\s"\\]+?)\)(?![\w.])/g)].map(x => x[1]);
  const all = (s.match(/https?:\/\/[^\s"'<>\\\]]+/g) || []).map(u => {
    u = u.replace(/[.,;:*]+$/, '');
    while (u.endsWith(')') && u.split(')').length > u.split('(').length) u = u.slice(0, -1);
    return u;
  });
  return [...new Set(all)].map(u => ({url: u, image: md.includes(u) || (/\.(png|jpe?g|gif|webp|svg)(\?|$)/i.test(u) && !/\/wiki\/(File|Fichier):/i.test(u))}));
}
const host = u => { try { return new URL(u).hostname; } catch { return 'site inconnu'; } };
const state = (u, rec) => rec?.fileId ? 'Image archivée' : rec?.status || (u.image ? 'Image à récupérer' : 'Page web, contenu non vérifié');

async function storeImage(blob, name, extra) {
  const bytes = new Uint8Array(await blob.arrayBuffer()), type = sniff(bytes, name);
  if (!type.mime.startsWith('image/')) throw new Error('ce contenu n’est pas une image');
  const id = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(x => x.toString(16).padStart(2, '0')).join('');
  const old = await DB.get('files', id);
  const fids = [...new Set([...(old?.fids || []), ...(extra.fids || [])])];
  await DB.put('files', old ? {...old, fids} : {id, name, size: bytes.length, ...type, fids, zip: extra.origin, later: true, imported: Date.now(), blob: new Blob([bytes], {type: type.mime})});
  return id;
}

function picker(done) {
  const i = h('input', {type: 'file', accept: 'image/*'});
  i.onchange = () => done(i.files[0]).catch(e => alert('Import impossible : ' + e.message));
  return h('label', {}, 'Importer ma copie ', i);
}

function imageCard(u, rec, file, ctx, redraw) {
  const save = extra => DB.put('images', {...rec, id: u.url, ...ctx, ...extra}).then(redraw);
  const keep = (blob, how, src = u.url, licence = rec?.licence) => storeImage(blob, decodeURIComponent(src.split('?')[0].split('/').pop()) || 'image', {origin: how})
    .then(fileId => save({fileId, imageUrl: src, licence, site: host(u.url), retrieved: Date.now(), how}));
  const get = async () => {
    if (!confirm(`Contacter ${host(u.url)} et copier cette image ? Vérifiez que vous en avez le droit.`)) return;
    try {
      const r = await fetch(u.url, {credentials: 'omit', referrerPolicy: 'no-referrer'});
      if (!r.ok) return save({status: [404, 410].includes(r.status) ? 'Image introuvable' : 'Image non vérifiée'});
      await keep(await r.blob(), 'récupération web');
    } catch (e) { alert('Récupération bloquée ou impossible. Ouvrez la source puis importez votre copie.'); save({status: 'Image non vérifiée'}); }
  };
  const wiki = !u.image && /(^|\.)(wikipedia|wikimedia)\.org$/.test(host(u.url)) && u.url.includes('/wiki/');
  const found = h('div', {className: 'grid'});
  const list = async () => {
    found.textContent = 'Recherche des images…';
    try {
      const x = new URL(u.url), media = x.hash.match(/\/media\/(.+)$/);
      const title = decodeURIComponent(media ? media[1] : x.pathname.split('/wiki/')[1]).replace(/_/g, ' ');
      const api = `${x.origin.replace('.m.', '.')}/w/api.php?action=query&format=json&origin=*&prop=imageinfo&iiprop=url|mime|extmetadata&iiurlwidth=960&titles=${encodeURIComponent(title)}`
        + (/^(File|Fichier):/i.test(title) ? '' : '&generator=images&gimlimit=50');
      const data = await (await fetch(api, {credentials: 'omit'})).json();
      const imgs = Object.values(data.query?.pages || {}).map(p => p.imageinfo?.[0]).filter(i => i && /^image\/(jpeg|png|gif|webp|tiff)$/.test(i.mime));
      found.replaceChildren(...imgs.map(i => {
        const src = i.thumburl || i.url, licence = i.extmetadata?.LicenseShortName?.value || '';
        return h('div', {className: 'card'}, h('img', {src, alt: ''}), h('small', {}, licence || 'Licence à vérifier'),
          h('button', {onclick: async () => {
            try { const r = await fetch(src, {credentials: 'omit'}); if (!r.ok) throw new Error(r.status); await keep(await r.blob(), 'Wikimedia', src, licence); }
            catch (e) { alert('Récupération impossible : ' + e.message); }
          }}, 'Archiver'));
      }));
      if (!imgs.length) found.textContent = 'Aucune image trouvée sur cette page.';
    } catch (e) { found.textContent = 'Recherche impossible : ' + e.message; }
  };
  return h('div', {className: file ? 'card' : 'miss'}, h('b', {}, state(u, rec)), h('br'),
    h('a', {href: u.url, target: '_blank', rel: 'noopener noreferrer'}, u.url),
    file ? [preview(file), h('small', {}, `Ajoutée après l’export (${rec.how}, ${new Date(rec.retrieved).toLocaleDateString('fr-FR')}). Licence : ${rec.licence || 'non renseignée'} `),
      h('button', {onclick: () => { const l = prompt('Licence ou droits', rec.licence || ''); if (l !== null) save({licence: l}); }}, 'Noter la licence')]
    : h('div', {className: 'row'}, u.image ? h('button', {onclick: get}, 'Récupérer') : null, wiki ? h('button', {onclick: list}, 'Voir les images de la page') : null, picker(f => keep(f, 'import manuel'))), file ? null : found);
}

async function gallery() {
  const [convs, recs, files] = await Promise.all(['conversations', 'images', 'files'].map(s => DB.all(s)));
  const R = new Map(recs.map(r => [r.id, r])), F = new Map(files.map(f => [f.id, f])), items = new Map();
  for (const c of convs) messages(JSON.parse(c.json)).forEach((m, i) => m.urls.forEach(u => {
    if (!items.has(u.url)) items.set(u.url, {u, c, i, m});
  }));
  const all = [...items.values()], label = x => state(x.u, R.get(x.u.url));
  const sel = (name, values) => h('select', {ariaLabel: name}, h('option', {value: ''}, name), [...new Set(values)].map(v => h('option', {}, v)));
  const st = sel('Tous les statuts', all.map(label)), site = sel('Tous les sites', all.map(x => host(x.u.url))), role = sel('Tous les auteurs', all.map(x => x.m.role));
  const kind = sel('Images et liens', ['Images', 'Liens web']), since = h('input', {type: 'date', ariaLabel: 'Depuis'}), box = h('div');
  let max = 30;
  const draw = () => {
    const res = all.filter(x => (!st.value || label(x) === st.value) && (!site.value || host(x.u.url) === site.value) && (!role.value || x.m.role === role.value)
      && (!kind.value || x.u.image === (kind.value === 'Images')) && (!since.value || x.m.date >= new Date(since.value) / 1000));
    box.replaceChildren(h('p', {}, `${res.length} référence(s)`), ...res.slice(0, max).map(x => h('div', {},
      h('button', {onclick: () => open(x.c)}, x.c.title), imageCard(x.u, R.get(x.u.url), F.get(R.get(x.u.url)?.fileId), {conv: x.c.id, message: x.i, project: x.c.project}, gallery))),
      res.length > max ? h('button', {onclick: () => { max += 30; draw(); }}, 'Afficher plus') : '');
  };
  [st, site, role, kind, since].forEach(e => e.onchange = draw);
  const count = s => all.filter(x => x.u.image && label(x) === s).length;
  main.replaceChildren(h('h1', {}, 'Images et sources'), h('p', {}, `Archivées depuis le web ou à la main : ${all.filter(x => R.get(x.u.url)?.fileId).length}. À récupérer : ${count('Image à récupérer')}. Introuvables : ${count('Image introuvable')}. Non vérifiées : ${count('Image non vérifiée')}.`),
    h('div', {className: 'row'}, st, site, role, kind, since), box);
  draw();
}
