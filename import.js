const norm = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const fileIds = s => [...new Set((String(s).match(/(?:file[-_](?!service)|asset[-_])[A-Za-z0-9_-]{6,}/gi) || []).map(x => x.replace(/\.(dat|bin)$/i, '')))];

// Collecte prudente des identifiants de fichiers et pointeurs présents dans un message.
function collectRefs(value, out = new Set(), depth = 0) {
  if (depth > 12 || value == null) return [...out];
  if (typeof value === 'string') {
    fileIds(value).forEach(x => out.add(x));
  } else if (Array.isArray(value)) value.forEach(v => collectRefs(v, out, depth + 1));
  else if (typeof value === 'object') Object.values(value).forEach(v => collectRefs(v, out, depth + 1));
  return [...out];
}

// Parcours de l'arbre ; les branches alternatives sont conservées et signalées.
function messages(raw) {
  if (raw.pasted) return [{role: 'transcription collée', date: raw.create_time, text: raw.pasted, refs: [], urls: extUrls({content: raw.pasted})}];
  if (raw.chat_messages) return raw.chat_messages.map(m => ({role: m.sender === 'human' ? 'user' : 'assistant', date: Date.parse(m.created_at) / 1000,
    text: m.text || (m.content || []).map(c => c.text || '').join('\n'), refs: collectRefs([m.content, m.attachments, m.files]), urls: extUrls({content: m.content || m.text, metadata: m.attachments})}));
  const map = raw.mapping || {}, active = new Set(), seen = new Set(), out = [];
  for (let n = raw.current_node; map[n] && !active.has(n); n = map[n].parent) active.add(n);
  const stack = Object.keys(map).filter(k => !map[map[k].parent]).reverse();
  while (stack.length) {
    const k = stack.pop(); if (seen.has(k) || !map[k]) continue; seen.add(k);
    stack.push(...[...(map[k].children || [])].reverse());
    const m = map[k].message; if (!m) continue;
    const c = m.content || {}, parts = c.parts || [c.text ?? c.result ?? ''];
    const text = parts.map(p => typeof p === 'string' ? p : p?.text || '').filter(Boolean).join('\n');
    const refs = collectRefs([parts, m.metadata, m.attachments, m.files]);
    const urls = extUrls(m);
    if (text || refs.length || urls.length) out.push({urls, role: m.author?.role || 'inconnu', date: m.create_time, text, refs, alt: active.size > 0 && !active.has(k)});
  }
  return out;
}

function sniff(b, name = '') {
  const s = String.fromCharCode(...b.subarray(0, 32)), ext = (name.split('.').pop() || '').toLowerCase();
  const t = (format, mime) => ({format, mime});
  if (s.startsWith('\x89PNG')) return t('png', 'image/png');
  if (s.startsWith('\xff\xd8\xff')) return t('jpg', 'image/jpeg');
  if (s.startsWith('GIF8')) return t('gif', 'image/gif');
  if (s.startsWith('RIFF') && s.slice(8, 12) === 'WEBP') return t('webp', 'image/webp');
  if (s.startsWith('BM')) return t('bmp', 'image/bmp');
  if (s.startsWith('II*\0') || s.startsWith('MM\0*')) return t('tiff', 'image/tiff');
  if (s.slice(4, 12).includes('ftypavif') || s.slice(4, 12).includes('ftypavis')) return t('avif', 'image/avif');
  if (s.startsWith('\0\0\0\x0cjP  \r\n\x87\n')) return t('jp2', 'image/jp2');
  if (s.startsWith('RIFF') && s.slice(8, 12) === 'WAVE') return t('wav', 'audio/wav');
  if (s.startsWith('%PDF')) return t('pdf', 'application/pdf');
  if (s.startsWith('ID3')) return t('mp3', 'audio/mpeg');
  if (s.slice(4, 8) === 'ftyp') return t('mp4', 'video/mp4');
  if (s.startsWith('OggS')) return t('ogg', 'audio/ogg');
  if (s.startsWith('PK\x03\x04')) return t(['docx','xlsx','pptx','odt'].includes(ext) ? ext : 'zip', 'application/octet-stream');
  if (s.startsWith('\xd0\xcf\x11\xe0')) return t(['doc','xls','ppt'].includes(ext) ? ext : 'office ancien', 'application/octet-stream');
  const head = new TextDecoder().decode(b.subarray(0, 4000));
  if (/<svg[\s>]/i.test(head)) return t('svg', 'image/svg+xml');
  if (!head.includes('\0') && head.split('\ufffd').length < 4) return t(['csv','json','md','html'].includes(ext) ? ext : 'txt', 'text/plain');
  return t('incertain', 'application/octet-stream');
}

async function readZips(list, say) {
  const found = {convs: [], entries: [], names: {}, errors: [], manifests: []};
  for (const f of list) {
    say(`Ouverture de ${f.name}…`);
    try {
      const zip = await JSZip.loadAsync(f);
      for (const e of Object.values(zip.files)) {
        if (e.dir) continue;
        const base = e.name.split('/').pop();
        const isConv = /^conversations(-\d+)?\.json$/i.test(base);
        try {
          if (isConv || ['conversation_asset_file_names.json','export_manifest.json','manifest.json'].includes(base)) {
            const json = JSON.parse(await e.async('string'));
            if (isConv && Array.isArray(json)) json.forEach(c => found.convs.push(c));
            else if (base === 'conversation_asset_file_names.json') {
              const walk = (obj, prefix = '') => { if (!obj || typeof obj !== 'object') return; for (const [k,v] of Object.entries(obj)) { if (typeof v === 'string') { found.names[k.split('/').pop()] = v; found.names[prefix + k] = v; } else walk(v, prefix + k + '/'); } };
              walk(json);
            } else found.manifests.push({name: e.name, data: json});
          }
          if (!isConv && !['conversation_asset_file_names.json','export_manifest.json','manifest.json'].includes(base)) found.entries.push({e, base, zip: f.name});
        } catch (x) { found.errors.push(`${e.name} illisible : ${x.message}`); }
      }
    } catch (x) { found.errors.push(`${f.name} : ${x.message}`); }
  }
  return found;
}

async function saveImport(found, chosen, say) {
  let added = 0, dup = 0, files = 0, imageCount = 0, n = 0;
  for (const raw of chosen) {
    try {
      const msgs = messages(raw), cid = raw.conversation_id || raw.id || raw.uuid || crypto.randomUUID(), json = JSON.stringify(raw);
      let id = cid, old = await DB.get('conversations', id);
      if (old && old.json !== json) { id = `${cid}~${raw.update_time || Date.now()}`; old = await DB.get('conversations', id); }
      if (old && old.json === json) { dup++; continue; }
      await DB.put('conversations', {id, json, ia: raw.chat_messages ? 'Claude' : raw.ia || 'ChatGPT', title: raw.title || raw.name || 'Sans titre', created: raw.create_time ?? Date.parse(raw.created_at) / 1000,
        updated: raw.update_time ?? raw.updated_at, project: '', version: id !== cid, refs: [...new Set(msgs.flatMap(m => m.refs))],
        search: norm((raw.title || raw.name) + ' ' + msgs.map(m => m.text).join(' '))});
      added++; say(`Conversations : ${added}/${chosen.length}`);
    } catch (x) { found.errors.push(`${raw.title || 'Conversation'} : ${x.message}`); }
  }
  for (const {e, base, zip} of found.entries) {
    say(`Fichiers : ${++n}/${found.entries.length}`);
    try {
      const bytes = await e.async('uint8array');
      const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(x => x.toString(16).padStart(2, '0')).join('');
      const mapped = found.names[base] || found.names[e.name] || base;
      const name = mapped.split('/').pop(), type = sniff(bytes, name), old = await DB.get('files', hash);
      if (type.mime.startsWith('image/')) imageCount++;
      const fids = [...new Set([...(old?.fids || []), ...fileIds(base), ...fileIds(e.name), ...fileIds(mapped)])];
      if (old) { await DB.put('files', {...old, fids, mappedName: name}); continue; }
      await DB.put('files', {id: hash, name, mappedName: name !== base ? name : undefined, path: e.name, zip, size: bytes.length, ...type, fids,
        imported: Date.now(), blob: new Blob([bytes], {type: type.mime})});
      files++;
    } catch (x) { found.errors.push(`${e.name} : ${x.message}`); }
  }
  return `${added} conversation(s), ${files} nouveau(x) fichier(s), dont ${imageCount} image(s) reconnue(s) dans les éléments parcourus. ${dup} doublon(s) de conversation ignoré(s). Les images sans référence exploitable restent dans la bibliothèque.`;
}
