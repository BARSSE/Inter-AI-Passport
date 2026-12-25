const norm = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const fileIds = s => String(s).match(/file[-_](?!service)[A-Za-z0-9]{6,}/g) || [];

// Ordre de l'arbre ; les messages hors de la branche active sont marqués
function messages(raw) {
  if (raw.pasted) return [{role: 'transcription collée', date: raw.create_time, text: raw.pasted, refs: [], urls: extUrls({content: raw.pasted})}];
  if (raw.chat_messages) return raw.chat_messages.map(m => ({role: m.sender === 'human' ? 'user' : 'assistant', date: Date.parse(m.created_at) / 1000,
    text: m.text || (m.content || []).map(c => c.text || '').join('\n'), refs: [], urls: extUrls({content: m.content || m.text, metadata: m.attachments})}));
  const map = raw.mapping || {}, active = new Set(), seen = new Set(), out = [];
  for (let n = raw.current_node; map[n] && !active.has(n); n = map[n].parent) active.add(n);
  const stack = Object.keys(map).filter(k => !map[map[k].parent]).reverse();
  while (stack.length) {
    const k = stack.pop(); if (seen.has(k) || !map[k]) continue; seen.add(k);
    stack.push(...[...(map[k].children || [])].reverse());
    const m = map[k].message; if (!m) continue;
    const c = m.content || {}, parts = c.parts || [c.text ?? c.result ?? ''];
    const text = parts.map(p => typeof p === 'string' ? p : p?.text || '').filter(Boolean).join('\n');
    const refs = [...new Set([
      ...parts.flatMap(p => p && typeof p === 'object' ? fileIds(JSON.stringify(p)) : []),
      ...(m.metadata?.attachments || []).flatMap(a => fileIds(a.id))])];
    const urls = extUrls(m);
    if (text || refs.length || urls.length) out.push({urls, role: m.author?.role || 'inconnu', date: m.create_time, text, refs, alt: active.size > 0 && !active.has(k)});
  }
  return out;
}

function sniff(b, name) {
  const s = String.fromCharCode(...b.subarray(0, 16)), ext = (name.split('.').pop() || '').toLowerCase();
  const t = (format, mime) => ({format, mime});
  if (s.startsWith('\x89PNG')) return t('png', 'image/png');
  if (s.startsWith('\xff\xd8\xff')) return t('jpg', 'image/jpeg');
  if (s.startsWith('GIF8')) return t('gif', 'image/gif');
  if (s.startsWith('RIFF') && s.slice(8, 12) === 'WEBP') return t('webp', 'image/webp');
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
  const found = {convs: [], entries: [], names: {}, errors: []};
  for (const f of list) {
    say(`Ouverture de ${f.name}…`);
    try {
      const zip = await JSZip.loadAsync(f);
      for (const e of Object.values(zip.files)) {
        if (e.dir) continue;
        const base = e.name.split('/').pop();
        const isConv = /^conversations(-\d+)?\.json$/.test(base);
        try {
          if (isConv || base === 'conversation_asset_file_names.json') {
            const json = JSON.parse(await e.async('string'));
            if (isConv) json.forEach(c => found.convs.push(c));
            else for (const [k, v] of Object.entries(json)) if (typeof v === 'string') found.names[k.split('/').pop()] = v;
          }
          if (!isConv) found.entries.push({e, base, zip: f.name});
        } catch (x) { found.errors.push(`${e.name} illisible : ${x.message}`); }
      }
    } catch (x) { found.errors.push(`${f.name} : ${x.message}`); }
  }
  return found;
}

async function saveImport(found, chosen, say) {
  let added = 0, dup = 0, files = 0, n = 0;
  for (const raw of chosen) {
    try {
      const msgs = messages(raw), cid = raw.conversation_id || raw.id || raw.uuid || crypto.randomUUID(), json = JSON.stringify(raw);
      let id = cid, old = await DB.get('conversations', id);
      if (old && old.json !== json) { id = `${cid}~${raw.update_time}`; old = await DB.get('conversations', id); }
      if (old && old.json === json) { dup++; continue; }
      await DB.put('conversations', {id, json, ia: raw.chat_messages ? 'Claude' : raw.ia || 'ChatGPT', title: raw.title || raw.name || 'Sans titre', created: raw.create_time ?? Date.parse(raw.created_at) / 1000,
        updated: raw.update_time ?? raw.updated_at, project: '', version: id !== cid, refs: [...new Set(msgs.flatMap(m => m.refs))],
        search: norm((raw.title || raw.name) + ' ' + msgs.map(m => m.text).join(' '))});
      added++; say(`Conversations : ${added}/${chosen.length}`);
    } catch (x) { found.errors.push(`${raw.title} : ${x.message}`); }
  }
  for (const {e, base, zip} of found.entries) {
    say(`Fichiers : ${++n}/${found.entries.length}`);
    try {
      const bytes = await e.async('uint8array');
      const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(x => x.toString(16).padStart(2, '0')).join('');
      const name = found.names[base] || base, type = sniff(bytes, name), old = await DB.get('files', hash);
      const fids = [...new Set([...(old?.fids || []), ...fileIds(base), ...fileIds(name)])];
      if (old) { await DB.put('files', {...old, fids}); continue; }
      await DB.put('files', {id: hash, name, path: e.name, zip, size: bytes.length, ...type, fids,
        imported: Date.now(), blob: new Blob([bytes], {type: type.mime})});
      files++;
    } catch (x) { found.errors.push(`${e.name} : ${x.message}`); }
  }
  return `${added} conversation(s) et ${files} fichier(s) ajoutés, ${dup} doublon(s) ignoré(s).`;
}
