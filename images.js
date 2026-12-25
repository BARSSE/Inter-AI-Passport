function extUrls(m) {
  const serialized = JSON.stringify([m.content, m.metadata, m.attachments]);
  const urls = new Set((serialized.match(/https?:\\?\/\\?\/[^\s"'<>\\\]]+/g) || []).map(x => x.replace(/\\\//g, '/').replace(/[),.;]+$/, '')));
  const markdown = [...serialized.matchAll(/!\[[^\]]*\]\((https?:\/\/[^\s"\\]+?)\)/g)].map(x => x[1]);
  // Extraire les URL d'images explicites de métadonnées, même si elles ne sont pas dans le texte.
  const walk = (v, depth = 0) => {
    if (depth > 10 || !v) return;
    if (Array.isArray(v)) return v.forEach(x => walk(x, depth + 1));
    if (typeof v === 'object') for (const [k, x] of Object.entries(v)) {
      if (typeof x === 'string' && /(?:image|thumbnail|thumb|asset|media|download).*url|url.*(?:image|thumbnail|thumb)/i.test(k) && /^https?:\/\//i.test(x)) urls.add(x);
      else walk(x, depth + 1);
    }
  };
  walk(m);
  return [...urls].map(u => ({url: u, image: markdown.includes(u) || /\.(png|jpe?g|gif|webp|svg|avif|bmp|tiff?)(\?|#|$)/i.test(u) || serialized.includes(u) && /(?:image|thumbnail|asset|media)/i.test(serialized.slice(Math.max(0, serialized.indexOf(u)-160), serialized.indexOf(u)+u.length+40))}));
}
const host = u => { try { return new URL(u).hostname; } catch { return 'site inconnu'; } };
const state = (u, rec) => rec?.fileId ? 'Image archivée' : rec?.status || (u.image ? 'Image à récupérer' : 'Page web à explorer');

async function storeImage(blob, name, extra = {}) {
  const bytes = new Uint8Array(await blob.arrayBuffer()), type = sniff(bytes, name);
  if (!type.mime.startsWith('image/')) throw new Error(`contenu non reconnu comme image (${type.format})`);
  const id = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(x => x.toString(16).padStart(2, '0')).join('');
  const old = await DB.get('files', id), fids = [...new Set([...(old?.fids || []), ...(extra.fids || [])])];
  await DB.put('files', old ? {...old, fids} : {id, name, size: bytes.length, ...type, fids, zip: extra.origin || 'import manuel', later: true, imported: Date.now(), blob: new Blob([bytes], {type: type.mime})});
  return id;
}
function picker(done) {
  const i = h('input', {type: 'file', accept: 'image/*'});
  i.onchange = () => { if (i.files[0]) done(i.files[0]).catch(e => alert('Import impossible : ' + e.message)); };
  return h('label', {}, 'Importer une copie ', i);
}
function safeName(u) { try { return decodeURIComponent(new URL(u).pathname.split('/').pop()) || 'image'; } catch { return 'image'; } }

function imageCard(u, rec, file, ctx, redraw) {
  const save = extra => DB.put('images', {...rec, id: u.url, ...ctx, ...extra}).then(redraw);
  const keep = async (blob, how, src = u.url, licence = rec?.licence) => {
    const fileId = await storeImage(blob, safeName(src), {origin: how});
    await save({fileId, imageUrl: src, licence, site: host(u.url), retrieved: Date.now(), how, status: 'Image archivée'});
  };
  const get = async (src = u.url) => {
    if (!confirm(`Contacter ${host(src)} et copier cette image ? Vérifiez que vous avez le droit de l’archiver.`)) return;
    try {
      const r = await fetch(src, {credentials: 'omit', referrerPolicy: 'no-referrer'});
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const blob = await r.blob();
      if (!blob.type.startsWith('image/')) throw new Error(`Le serveur a renvoyé ${blob.type || 'un contenu inconnu'}, pas une image.`);
      await keep(blob, 'récupération web', src);
    } catch (e) { await save({status: 'Récupération bloquée ou impossible', error: e.message}); alert(`Impossible de télécharger cette image depuis le navigateur. ${e.message}\n\nTu peux ouvrir la source ou importer une copie.`); }
  };
  const found = h('div', {className: 'grid'});
  const directPreview = u.image ? h('img', {src: u.url, alt: 'Aperçu distant', loading: 'lazy', referrerPolicy: 'no-referrer', onerror: e => { e.target.hidden = true; }}) : null;
  const inspectPage = async () => {
    found.replaceChildren(h('p', {}, 'Analyse de la page…'));
    try {
      const r = await fetch(u.url, {credentials: 'omit', referrerPolicy: 'no-referrer'});
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const html = await r.text(), doc = new DOMParser().parseFromString(html, 'text/html'), base = new URL(u.url);
      const candidates = new Map();
      const add = (raw, source, alt = '') => {
        if (!raw) return;
        try { const absolute = new URL(raw, base).href; if (/^https?:/i.test(absolute) && !candidates.has(absolute)) candidates.set(absolute, {url: absolute, source, alt}); } catch {}
      };
      doc.querySelectorAll('img').forEach(img => { add(img.currentSrc || img.getAttribute('src'), 'balise img', img.alt); add(img.getAttribute('data-src'), 'image différée', img.alt); add(img.getAttribute('data-original'), 'image originale', img.alt); (img.getAttribute('srcset') || '').split(',').forEach(s => add(s.trim().split(/\s+/)[0], 'srcset', img.alt)); });
      doc.querySelectorAll('meta[property="og:image"],meta[name="twitter:image"],meta[property="og:image:secure_url"]').forEach(x => add(x.content, 'métadonnée de partage'));
      doc.querySelectorAll('a[href]').forEach(a => { if (/\.(png|jpe?g|gif|webp|avif|bmp|tiff?)(\?|#|$)/i.test(a.href)) add(a.href, 'lien vers une image', a.textContent.trim()); });
      const imgs = [...candidates.values()].filter(x => !/\.svg(\?|#|$)/i.test(x.url)).slice(0, 60);
      if (!imgs.length) { found.replaceChildren(h('p', {}, 'Aucune image détectable dans le HTML accessible. Les images chargées par script ou bloquées ne sont pas visibles ici.')); return; }
      found.replaceChildren(h('p', {}, `${imgs.length} image(s) ou miniature(s) repérée(s). Certaines peuvent être décoratives ou dupliquées.`), ...imgs.map(x => {
        const card = h('div', {className: 'card'}), img = h('img', {src: x.url, alt: x.alt || '', loading: 'lazy', referrerPolicy: 'no-referrer'});
        img.onerror = () => { img.hidden = true; };
        card.append(img, h('small', {}, `${x.source}${x.alt ? ' — ' + x.alt : ''}`), h('a', {href: x.url, target: '_blank', rel: 'noopener noreferrer'}, 'Ouvrir l’image'), h('button', {onclick: () => get(x.url)}, 'Archiver cette image'));
        return card;
      }));
    } catch (e) {
      found.replaceChildren(h('p', {className: 'miss'}, `Exploration impossible : le site bloque probablement l’accès depuis Inter-AI Passport (CORS), ou n’est pas joignable. Détail : ${e.message}`), h('p', {}, 'Solution : ouvrir la page dans un nouvel onglet puis importer manuellement les images que tu souhaites conserver. Le navigateur peut afficher une image distante sans autoriser son téléchargement par le site.'));
    }
  };
  const actions = h('div', {className: 'row'});
  if (u.image) actions.append(h('button', {onclick: () => get()}, 'Récupérer l’image'));
  actions.append(h('button', {onclick: inspectPage}, 'Explorer la page'), picker(f => keep(f, 'import manuel')));
  const box = h('div', {className: file ? 'card' : 'miss'}, h('b', {}, state(u, rec)), h('br'), h('a', {href: u.url, target: '_blank', rel: 'noopener noreferrer'}, u.url));
  if (file) box.append(preview(file), h('small', {}, `Archivée (${rec?.how || 'source inconnue'}${rec?.retrieved ? ', ' + new Date(rec.retrieved).toLocaleDateString('fr-FR') : ''}). Licence : ${rec?.licence || 'non renseignée'}.`), h('button', {onclick: () => { const l = prompt('Licence ou droits', rec?.licence || ''); if (l !== null) save({licence: l}); }}, 'Noter la licence'));
  else box.append(directPreview, actions, found);
  return box;
}

async function gallery() {
  const [convs, recs, files] = await Promise.all(['conversations', 'images', 'files'].map(s => DB.all(s)));
  const R = new Map(recs.map(r => [r.id, r])), F = new Map(files.map(f => [f.id, f])), items = new Map();
  for (const c of convs) messages(JSON.parse(c.json)).forEach((m, i) => m.urls.forEach(u => {
    if (!items.has(u.url)) items.set(u.url, {u, c, i, m});
  }));
  const all = [...items.values()], label = x => state(x.u, R.get(x.u.url));
  const sel = (name, values) => h('select', {ariaLabel: name}, h('option', {value: ''}, name), [...new Set(values)].map(v => h('option', {value: v}, v)));
  const st = sel('Tous les statuts', all.map(label)), site = sel('Tous les sites', all.map(x => host(x.u.url))), role = sel('Tous les auteurs', all.map(x => x.m.role));
  const kind = sel('Images et pages', ['Images directes', 'Pages web']), since = h('input', {type: 'date', ariaLabel: 'Depuis'}), box = h('div');
  let max = 30;
  const draw = () => {
    const res = all.filter(x => (!st.value || label(x) === st.value) && (!site.value || host(x.u.url) === site.value) && (!role.value || x.m.role === role.value)
      && (!kind.value || x.u.image === (kind.value === 'Images directes')) && (!since.value || x.m.date >= new Date(since.value) / 1000));
    box.replaceChildren(h('p', {}, `${res.length} référence(s)`), ...res.slice(0, max).map(x => h('div', {},
      h('button', {onclick: () => open(x.c)}, x.c.title), imageCard(x.u, R.get(x.u.url), F.get(R.get(x.u.url)?.fileId), {conv: x.c.id, message: x.i, project: x.c.project}, gallery))));
    if (res.length > max) box.append(h('button', {onclick: () => { max += 30; draw(); }}, 'Afficher plus'));
  };
  [st, site, role, kind, since].forEach(e => e.onchange = draw);
  const archived = all.filter(x => R.get(x.u.url)?.fileId).length;
  const linkedFileIds = new Set(recs.map(r => r.fileId).filter(Boolean));
  const standalone = files.filter(f => f.mime?.startsWith('image/') && !linkedFileIds.has(f.id));
  const orphanBox = h('div', {className: 'grid'});
  orphanBox.append(...standalone.map(f => h('div', {className: 'card'}, h('b', {}, f.name), h('small', {}, `Image importée depuis ${f.zip || 'une source locale'} — association à une conversation inconnue`), preview(f))));
  main.replaceChildren(h('h1', {}, 'Images et sources'), h('p', {}, `${archived} image(s) archivée(s) parmi les ${all.length} URL repérées. Une URL de page n’est pas automatiquement une image.`), h('div', {className: 'row'}, st, site, role, kind, since), box,
    h('h2', {}, `Images importées sans conversation associée (${standalone.length})`), h('p', {}, 'Ces fichiers sont conservés. Le site ne les rattache pas automatiquement à un message sans preuve suffisante.'), orphanBox);
  draw();
}
