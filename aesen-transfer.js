(() => {
  'use strict';
  const keys = ['skd-progress','arena-best','arena-hist','arena-prof','wrong-book','skd-radar','skd-radar-to','skd-day','skd-glo','rk-nama','skd-onb','skd-plan','skd-target','skd-skorlog','skd-pers','skd-streak','mat-read','sk-done','skd-actlog','skd-time','skd-pg-prof','skd-pomo-total'];
  const panel = document.createElement('section');
  panel.id = 'aesen-transfer';
  panel.innerHTML = '<h2>Cadangan progres</h2><p>Simpan progres dengan kode pribadi, lalu pulihkan di perangkat lain.</p><label>Kode cadangan <input type="text" autocomplete="off" spellcheck="false" placeholder="Kosongkan untuk membuat kode baru"></label><div><button type="button" data-aesen="save">Simpan ke cloud</button><button type="button" data-aesen="restore">Pulihkan dari cloud</button><button type="button" data-aesen="copy">Salin kode</button><button type="button" data-aesen="download">Unduh cadangan</button><button type="button" data-aesen="import">Buka cadangan</button></div><p role="status"></p><input type="file" accept=".json,application/json" hidden>';
  // Keep this card outside dynamic progress sections that redraw on each visit.
  const progress = document.querySelector('#view-progres');
  if (!progress) return;
  progress.append(panel);
  const codeField = panel.querySelector('input[type=text]');
  const upload = panel.querySelector('input[type=file]');
  const status = panel.querySelector('[role=status]');
  const codeKey = 'aesen-backup-code';
  const endpoint = window.AESEN_APPS_SCRIPT_URL || '';
  const isEndpoint = /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(endpoint);
  codeField.value = localStorage.getItem(codeKey) || '';
  const notify = text => { status.textContent = text; };
  if (!isEndpoint) notify('Cloud belum dikonfigurasi. Cadangan file masih bisa disimpan dan dibuka.');
  function newCode() {
    return Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, '0')).join('');
  }
  function snapshot() {
    const data = Object.fromEntries(keys.flatMap(key => {
      const value = localStorage.getItem(key);
      return value === null ? [] : [[key,value]];
    }));
    return { version:1, savedAt:new Date().toISOString(), data };
  }
  function validate(backup) {
    if (!backup || backup.version !== 1 || !backup.data || Array.isArray(backup.data)
      || typeof backup.data !== 'object' || Object.keys(backup.data).some(key => !keys.includes(key))
      || Object.values(backup.data).some(value => typeof value !== 'string')) throw Error('Format cadangan tidak dikenal.');
    if (new TextEncoder().encode(JSON.stringify(backup)).length > 250000) throw Error('Cadangan melebihi batas 250 KB.');
    return backup;
  }
  function restore(backup, code) {
    validate(backup);
    if (!confirm('Pulihkan cadangan ini dan ganti progres lokal?')) return;
    const previous = snapshot();
    const previousCode = localStorage.getItem(codeKey);
    try {
      for (const key of keys) {
        if (Object.hasOwn(backup.data,key)) localStorage.setItem(key,backup.data[key]);
        else localStorage.removeItem(key);
      }
      if (code) localStorage.setItem(codeKey,code);
    } catch (error) {
      for (const key of keys) {
        if (Object.hasOwn(previous.data,key)) localStorage.setItem(key,previous.data[key]);
        else localStorage.removeItem(key);
      }
      if (previousCode) localStorage.setItem(codeKey,previousCode);
      throw error;
    }
    location.reload();
  }
  async function request(action, code, backup) {
    if (!isEndpoint) throw Error('Atur URL Web App AESEN di transfer-config.js terlebih dahulu.');
    const response = await fetch(endpoint, {
      method:'POST', headers:{'Content-Type':'text/plain;charset=utf-8'},
      body:JSON.stringify({action,code,backup})
    });
    if (!response.ok) throw Error('Server cadangan tidak tersedia.');
    const result = await response.json();
    if (!result.ok) throw Error(result.error || 'Permintaan gagal.');
    return result;
  }
  panel.addEventListener('click',async event => {
    const button=event.target.closest('[data-aesen]');
    if (!button) return;
    const action=button.dataset.aesen;
    let code=codeField.value.trim().toLowerCase();
    button.disabled=true;
    try {
      if(action==='save'){
        const backup=validate(snapshot());
        if (!Object.keys(backup.data).length) throw Error('Belum ada progres untuk disimpan.');
        if (!code) code=newCode();
        else if (!confirm('Perbarui cadangan cloud untuk kode ini?')) return;
        if (!/^[0-9a-f]{64}$/.test(code)) throw Error('Kode cadangan harus berisi 64 karakter heksadesimal.');
        await request('save',code,backup);
        codeField.value=code;
        localStorage.setItem(codeKey,code);
        notify('Cadangan tersimpan. Simpan kode ini di tempat pribadi.');
      } else if(action==='restore'){
        if (!/^[0-9a-f]{64}$/.test(code)) throw Error('Masukkan kode cadangan yang lengkap.');
        const result=await request('load',code);
        restore(result.backup,code);
      } else if(action==='copy'){
        if (!code) throw Error('Belum ada kode.');
        await navigator.clipboard.writeText(code);
        notify('Kode disalin.');
      } else if(action==='download'){
        const url=URL.createObjectURL(new Blob([JSON.stringify(validate(snapshot()))],{type:'application/json'}));
        const link=document.createElement('a');link.href=url;link.download='AESEN-progres.json';link.click();
        setTimeout(()=>URL.revokeObjectURL(url),1000);
      } else if(action==='import') upload.click();
    } catch(error){notify(error.message || 'Gagal memproses cadangan.');}
    finally {button.disabled=false;}
  });
  upload.onchange=async()=>{
    const file=upload.files[0];
    if(!file)return;
    try{
      if(file.size>250000) throw Error('Cadangan melebihi batas 250 KB.');
      restore(JSON.parse(await file.text()));
    }catch(error){notify(error.message);}
    upload.value='';
  };
  // Prevent legacy purchase and transfer handlers from being reached.
  document.addEventListener('click', event=>{
    const legacy=event.target.closest('[data-kopi],[data-pd],a[href="about:blank"]');
    if(legacy){event.preventDefault();event.stopImmediatePropagation();}
  },true);
})();
