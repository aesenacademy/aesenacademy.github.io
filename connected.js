(() => {
  const sdkUrl = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2';
  const guestLoad = load;
  const guestStore = store;
  const guestSave = save;
  const lessonCount = lessons.length - extra.length;
  const renderLearning = render;
  const finishLearning = finish;
  const pages = ['Akun', 'Konten Cloud', 'AESEN League'];
  const historyPrefix = 'attempt:';
  const collections = /^aesen-(completed|flash-known|plan-\d{4}-\d{1,2}-\d{1,2})$/;
  let client, user = null, admin = false, message = 'Mode tamu', timer, generation = 0;
  let syncing = false, syncAgain = false;
  let conflicts = [];
  names.splice(names.indexOf('Admin Studio'), 1, ...pages);

  function recordKey(account, key) {
    return 'aesen-account:' + account + ':' + key;
  }

  function entries(account) {
    const prefix = recordKey(account, 'sync:');
    return Object.keys(localStorage).filter(key => key.startsWith(prefix))
      .map(key => [key.slice(prefix.length), guestLoad(key, null)])
      .filter(([, entry]) => entry);
  }

  function record(account, key) {
    return guestLoad(recordKey(account, 'sync:' + key), null);
  }

  function writeRecord(account, key, entry) {
    guestStore(recordKey(account, 'sync:' + key), entry);
  }

  function canonical(a) {
    // Postgres jsonb may return object fields in a different order.
    const normalize = value => {
      if (Array.isArray(value)) return value.map(normalize);
      if (value && typeof value === 'object') {
        return Object.fromEntries(Object.keys(value).sort().map(key => [key, normalize(value[key])]));
      }
      return value;
    };
    return JSON.stringify(normalize(a));
  }

  function same(a, b) {
    return canonical(a) === canonical(b);
  }

  function queue(key, value) {
    const previous = record(user.id, key);
    if (previous && same(previous.value, value)) return;
    writeRecord(user.id, key, { value, revision: previous?.revision ?? 0, dirty: true });
    if (syncing) syncAgain = true;
    clearTimeout(timer);
    timer = setTimeout(() => sync(), 700);
  }

  function validHistory(value) {
    return value && typeof value.date === 'string' && ['Latihan', 'Tryout'].includes(value.mode)
      && Number.isFinite(value.score) && Array.isArray(value.results)
      && value.results.every(r => r && types.includes(r.type) && Number.isFinite(r.score))
      && (value.wrong === undefined || (Array.isArray(value.wrong) && value.wrong.every(Number.isInteger)))
      && (value.details === undefined || (Array.isArray(value.details)
        && value.details.every(r => r && Number.isInteger(r.topic) && Number.isFinite(r.score))));
  }

  function cleanCollection(key, value) {
    if (!Array.isArray(value)) return [];
    if (key === 'aesen-completed') {
      return [...new Set(value.filter(i => Number.isInteger(i) && i >= 0 && i < lessonCount))];
    }
    if (key === 'aesen-flash-known') {
      return [...new Set(value.filter(i => Number.isInteger(i) && i >= 0 && i < library02.length))];
    }
    return value.filter(x => x && Number.isInteger(x.i) && x.i >= 0 && x.i < lessonCount)
      .map(x => ({ i: x.i, done: x.done === true }));
  }

  store = (key, value) => {
    if (!user) return guestStore(key, value);
    if (collections.test(key)) return queue(key, cleanCollection(key, value));
    return guestStore(recordKey(user.id, key), value);
  };

  load = (key, fallback) => {
    if (!user) return guestLoad(key, fallback);
    if (!collections.test(key)) return guestLoad(recordKey(user.id, key), fallback);
    const value = record(user.id, key)?.value;
    return value == null ? fallback : cleanCollection(key, value);
  };

  save = () => {
    if (!user) return guestSave();
    if (completed.length || record(user.id, 'aesen-completed')) store('aesen-completed', completed);
  };

  function saveAttempt(item) {
    if (!validHistory(item)) return;
    item.syncId ??= crypto.randomUUID();
    queue(historyPrefix + item.syncId, item);
  }

  // Save a completed attempt after Build 02 has added its analytics fields.
  let finishing = false;
  const saveConnected = save;
  save = () => { if (!finishing) saveConnected(); };
  finish = (...args) => {
    const before = history.length;
    finishing = true;
    try {
      return finishLearning(...args);
    } finally {
      finishing = false;
      if (history.length !== before) {
        if (user) saveAttempt(history.at(-1));
        else saveConnected();
      }
    }
  };

  function loadProgress() {
    if (!user) {
      history = guestLoad('aesen-history', []);
      completed = guestLoad('aesen-completed', []);
      return;
    }
    history = entries(user.id)
      .filter(([key, entry]) => key.startsWith(historyPrefix) && validHistory(entry.value))
      .map(([key, entry], index) => ({ ...entry.value, syncId: key.slice(historyPrefix.length), index }))
      .sort((a, b) => (a.timestamp ?? 0) - (b.timestamp ?? 0) || a.index - b.index)
      .map(({ index, ...entry }) => entry);
    completed = load('aesen-completed', []);
  }

  async function result(request) {
    const { data, error } = await request;
    if (error) throw error;
    return data;
  }

  function status(text) {
    message = text;
    const labels = [$('cloud-status'), $('account-status')];
    for (const label of labels) if (label) label.textContent = text;
  }

  async function sync(manual = false) {
    if (!user || !client) return;
    if (syncing) {
      syncAgain = true;
      return;
    }
    if (!navigator.onLine) return status('Offline. Perubahan tersimpan di perangkat ini.');
    const account = user.id;
    const started = generation;
    const current = () => generation === started;
    syncing = true;
    try {
      // Pin every request to the starting account, including during a cross-tab sign-out.
      const authSession = (await result(client.auth.getSession())).session;
      if (!current() || authSession?.user.id !== account) return;
      const db = window.supabase.createClient(projectUrl, publishableKey, {
        accessToken: async () => authSession.access_token
      });
      const remote = new Map();
      for (let offset = 0;; offset += 100) {
        const rows = await result(db.from('aesen_progress').select('item_key,payload,revision')
          .eq('user_id', account).order('item_key').range(offset, offset + 99));
        if (!current()) return;
        rows.forEach(row => remote.set(row.item_key, row));
        if (rows.length < 100) break;
      }
      const conflictsFound = [];
      for (const key of new Set([...remote.keys(), ...entries(account).map(([key]) => key)])) {
        if (!current()) return;
        if (!collections.test(key) && !/^attempt:[\da-f-]{36}$/.test(key)) continue;
        const local = record(account, key);
        const cloud = remote.get(key);
        const revision = cloud?.revision ?? 0;
        if (!local?.dirty || (cloud && same(cloud.payload, local.value))) {
          if (cloud) writeRecord(account, key, { value: cloud.payload, revision, dirty: false });
          continue;
        }
        if (local.revision !== revision && !manual) {
          conflictsFound.push(key);
          continue;
        }
        if (local.revision !== revision
          && !confirm('Konflik untuk ' + key + '. Gunakan versi perangkat ini? Pilih Batal untuk mempertahankan kedua versi dan menunda keputusan.')) {
          conflictsFound.push(key);
          continue;
        }
        const saved = await result(db.rpc('aesen_save_progress', {
          p_item_key: key, p_payload: local.value, p_expected_revision: revision
        }));
        if (!current()) return;
        if (saved == null) {
          conflictsFound.push(key);
          continue;
        }
        const latest = record(account, key);
        const changed = !same(latest.value, local.value);
        writeRecord(account, key, { value: changed ? latest.value : local.value, revision: saved, dirty: changed });
      }
      conflicts = conflictsFound;
      loadProgress();
      status(conflicts.length ? conflicts.length + ' konflik. Buka Akun untuk memilih versi.'
        : entries(account).some(([, entry]) => entry.dirty) ? 'Ada perubahan lokal yang menunggu.' : 'Progres tersinkron.');
      if (!session && page === 'Akun') render();
    } catch (error) {
      if (current()) status('Sinkronisasi tertunda. Progres tersimpan lokal. ' + error.message);
    } finally {
      syncing = false;
      if (user && (!current() || syncAgain)) setTimeout(() => sync(), 0);
      syncAgain = false;
    }
  }

  function switchUser(next) {
    if (next?.id === user?.id) return;
    generation++;
    admin = false;
    conflicts = [];
    names.splice(names.indexOf('AESEN League') + 1);
    if (session) persist();
    session = null;
    user = next;
    lessons.splice(lessonCount);
    if (!user) lessons.push(...extra);
    loadProgress();
    page = 'Akun';
    status(user ? 'Memeriksa akun dan sinkronisasi…' : 'Mode tamu');
    render();
    if (!user) return;
    const started = generation;
    const checkAdmin = async () => {
      try {
        const allowed = await result(client.rpc('aesen_is_admin'));
        if (generation !== started || !allowed) return;
        names.push('Admin Studio');
        admin = true;
        nav();
      } catch {
        // A missing migration leaves the admin menu hidden.
      }
    };
    checkAdmin();
    sync();
  }

  function importGuest() {
    if (!user || !confirm('Salin riwayat, modul yang selesai, dan flashcards milik tamu ke akun ini?')) return;
    const known = new Set(history.map(({ syncId, ...item }) => canonical(item)));
    for (const item of guestLoad('aesen-history', [])) {
      if (!validHistory(item) || known.has(canonical(item))) continue;
      history.push(item);
      known.add(canonical(item));
      saveAttempt(item);
    }
    completed = cleanCollection('aesen-completed', [...completed, ...guestLoad('aesen-completed', [])]);
    store('aesen-flash-known', [...load('aesen-flash-known', []), ...guestLoad('aesen-flash-known', [])]);
    save();
    status('Progres tamu disalin ke akun ini.');
    render();
  }

  function accountPage() {
    $('app').innerHTML = '<h1>Akun AESEN</h1><p id="account-status" role="status"></p>' +
      (user ? '<div class="card"><p id="account-email"></p><button id="sync-now">Sinkronkan sekarang</button> ' +
        '<button id="import-guest">Impor progres tamu</button> <button id="sign-out">Keluar</button>' +
        (conflicts.length ? ' <button id="use-cloud">Gunakan versi cloud untuk semua konflik</button>' : '') + '</div>'
        : '<form id="account-form" class="card"><label>Email<input name="email" type="email" autocomplete="email" required></label>' +
        '<label>Kata sandi<input name="password" type="password" autocomplete="current-password" required></label>' +
        '<button class="primary" value="login">Masuk</button> <button value="register">Daftar</button></form>');
    status(message);
    if (user) {
      $('account-email').textContent = user.email;
      $('sync-now').onclick = () => sync(true);
      $('import-guest').onclick = importGuest;
      if ($('use-cloud')) $('use-cloud').onclick = () => {
        if (syncing || !confirm('Buang perubahan lokal yang konflik dan gunakan versi cloud?')) return;
        for (const key of conflicts) {
          const entry = record(user.id, key);
          if (entry?.dirty) writeRecord(user.id, key, { ...entry, dirty: false });
        }
        sync();
      };
      $('sign-out').onclick = async () => {
        try {
          await result(client.auth.signOut({ scope: 'local' }));
        } catch (error) {
          status(error.message);
        }
      };
      return;
    }
    $('account-form').onsubmit = async event => {
      event.preventDefault();
      if (!client) return status('Layanan akun belum tersedia. Coba muat ulang saat online.');
      const form = event.currentTarget;
      const credentials = Object.fromEntries(new FormData(form));
      const buttons = [...form.querySelectorAll('button')];
      buttons.forEach(button => { button.disabled = true; });
      try {
        if (event.submitter?.value === 'register') {
          const data = await result(client.auth.signUp({
            ...credentials, options: { emailRedirectTo: location.origin + location.pathname }
          }));
          if (!data.session) status('Periksa email untuk konfirmasi pendaftaran.');
        } else {
          await result(client.auth.signInWithPassword(credentials));
        }
        form.reset();
      } catch (error) {
        status(error.message);
      } finally {
        buttons.forEach(button => { button.disabled = false; });
      }
    };
  }

  const projectUrl = 'https://heurqxpwqxldwlnmdnef.supabase.co';
  const publishableKey = 'sb_publishable_SrOAZ1tuGfsFblfKq9om_g_62haLsEb';

  function csvRows(text) {
    const rows = [];
    let row = [], cell = '', quoted = false, closed = false;
    text = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
    for (let i = 0; i <= text.length; i++) {
      const char = text[i] ?? '\n';
      if (quoted) {
        if (char === '"' && text[i + 1] === '"') {
          cell += '"';
          i++;
        } else if (char === '"') {
          quoted = false;
          closed = true;
        } else cell += char;
      } else if (char === ',' || char === '\n') {
        row.push(cell.trim());
        cell = '';
        closed = false;
        if (char === '\n') {
          if (row.some(Boolean)) rows.push(row);
          row = [];
        }
      } else if (char === '"' && cell === '' && !closed) quoted = true;
      else if (closed || char === '"') throw new Error('Tanda kutip CSV tidak valid.');
      else cell += char;
    }
    if (quoted || rows.length < 2) throw new Error('CSV harus memiliki header dan minimal satu baris data.');
    const header = rows.shift();
    if (new Set(header).size !== header.length || header.some(x => !/^[a-z_]+$/.test(x))) {
      throw new Error('Header CSV tidak valid.');
    }
    return rows.map((values, index) => {
      if (values.length !== header.length) throw new Error('Jumlah kolom salah pada baris data ' + (index + 1));
      return Object.fromEntries(header.map((key, col) => [key, values[col]]));
    });
  }

  function contentItem(fields) {
    const { kind, type } = fields;
    if (!types.includes(type)) throw new Error('Kategori harus TWK, TIU, atau TKP.');
    let payload;
    if (kind === 'lesson') {
      const { title, body, strategy = '', example = '' } = fields;
      if (!title || !body) throw new Error('Judul dan isi materi wajib diisi.');
      payload = { type, title, body, strategy, example };
    } else if (kind === 'question') {
      const { question, option_a, option_b, option_c, option_d, option_e, answer, explain, scores } = fields;
      const options = [option_a, option_b, option_c, option_d, option_e];
      const correct = ['A', 'B', 'C', 'D', 'E'].indexOf(answer);
      if (!question || options.some(o => !o) || correct < 0 || !explain) {
        throw new Error('Isi pertanyaan, lima opsi, jawaban A–E, dan pembahasan.');
      }
      payload = { type, question, options, correct, explain };
      if (type === 'TKP') {
        const weights = (scores || '').split('|');
        if (weights.length !== 5 || weights.some(weight => !/^[0-5]$/.test(weight))
          || Number(weights[correct]) !== 5) throw new Error('TKP memerlukan lima bobot 0–5 dipisahkan | dan bobot 5 untuk jawaban terbaik.');
        payload.scores = weights.map(Number);
      }
    } else throw new Error('Jenis konten harus lesson atau question.');
    if (new TextEncoder().encode(JSON.stringify(payload)).length > 60000) throw new Error('Konten terlalu panjang.');
    return { kind, payload };
  }

  function readContent(row) {
    const p = row.payload;
    if (!p || !types.includes(p.type)) return null;
    if (row.kind === 'lesson' && typeof p.title === 'string' && typeof p.body === 'string') return p;
    if (row.kind === 'question' && typeof p.question === 'string' && Array.isArray(p.options)
      && p.options.length === 5 && p.options.every(x => typeof x === 'string')
      && Number.isInteger(p.correct) && p.correct >= 0 && p.correct < 5 && typeof p.explain === 'string'
      && (p.scores === undefined || (Array.isArray(p.scores) && p.scores.length === 5
        && p.scores.every(x => Number.isInteger(x) && x >= 0 && x <= 5)))) return p;
    return null;
  }

  async function allContent(publishedOnly) {
    const items = [];
    for (let offset = 0;; offset += 100) {
      let request = client.from('aesen_content').select('id,kind,payload,published').order('id');
      if (publishedOnly) request = request.eq('published', true);
      const rows = await result(request.range(offset, offset + 99));
      items.push(...rows);
      if (rows.length < 100) return items;
    }
  }

  async function cloudContent() {
    $('app').innerHTML = '<h1>Konten Cloud</h1><p id="content-status" role="status">Memuat materi dan soal terbit…</p><div id="cloud-items"></div>';
    const list = $('cloud-items'), notice = $('content-status');
    if (!client) {
      notice.textContent = 'Konten cloud tersedia saat layanan terhubung.';
      return;
    }
    try {
      const rows = (await allContent(true)).filter(row => readContent(row));
      if (!list.isConnected) return;
      notice.textContent = rows.length ? '' : 'Belum ada materi atau soal terbit.';
      for (const row of rows) {
        const p = readContent(row);
        const card = document.createElement('details');
        card.className = 'card subject-' + p.type;
        card.innerHTML = '<summary><b>' + esc(p.type) + ' · ' + esc(p.title ?? p.question) + '</b></summary>';
        if (row.kind === 'lesson') {
          card.insertAdjacentHTML('beforeend', '<p>' + esc(p.body) + '</p>'
            + (p.strategy ? '<p><b>Strategi</b> ' + esc(p.strategy) + '</p>' : '')
            + (p.example ? '<p><b>Contoh</b> ' + esc(p.example) + '</p>' : ''));
        } else {
          const button = document.createElement('button');
          button.textContent = 'Kerjakan soal';
          button.onclick = () => start([{ ...p, topic: -1 }], false);
          card.append(button);
        }
        list.append(card);
      }
    } catch (error) {
      notice.textContent = 'Konten belum bisa dimuat. ' + error.message;
    }
  }

  function leaguePage() {
    $('app').innerHTML = '<h1>AESEN League</h1><p>Skor terverifikasi per musim.</p>'
      + (user ? '<form id="league-form" class="card"><label>Musim<input name="season" value="' + new Date().getFullYear() + '" maxlength="60" required></label>'
        + '<button class="primary">Lihat peringkat</button></form><p id="league-status" role="status"></p><div id="league-rows"></div>'
        : '<p>Masuk untuk melihat peringkat.</p><button onclick="go(\'Akun\')">Buka akun</button>');
    if (!user) return;
    const form = $('league-form'), notice = $('league-status'), list = $('league-rows');
    form.onsubmit = async event => {
      event.preventDefault();
      const button = form.querySelector('button');
      button.disabled = true;
      list.replaceChildren();
      notice.textContent = 'Memuat peringkat…';
      try {
        const rows = await result(client.rpc('aesen_leaderboard', { p_season: form.elements.season.value.trim() }));
        if (!list.isConnected) return;
        notice.textContent = rows.length ? '' : 'Belum ada skor terverifikasi untuk musim ini.';
        if (rows.length) {
          list.innerHTML = '<table class="card"><thead><tr><th>Peringkat</th><th>Alias</th><th>Skor</th></tr></thead><tbody>'
            + rows.map(row => '<tr><td>' + esc(row.place) + '</td><td>' + esc(row.public_alias)
              + '</td><td>' + esc(row.score) + '</td></tr>').join('') + '</tbody></table>';
        }
      } catch (error) {
        notice.textContent = error.message;
      } finally {
        button.disabled = false;
      }
    };
    form.requestSubmit();
  }

  function studioPage() {
    if (!admin) {
      $('app').innerHTML = '<h1>Admin Studio</h1><p>Akses admin diperlukan.</p>';
      return;
    }
    $('app').innerHTML = `<h1>Admin Studio</h1>
      <p id="studio-status" role="status"></p>
      <form id="studio-lesson" class="card">
        <h2>Tambahkan materi</h2>
        <label>Kategori<select name="type"><option>TWK</option><option>TIU</option><option>TKP</option></select></label>
        <label>Judul<input name="title" required></label>
        <label>Isi materi<textarea name="body" required></textarea></label>
        <label>Strategi<textarea name="strategy"></textarea></label>
        <label>Contoh<textarea name="example"></textarea></label>
        <button>Simpan draf</button>
      </form>
      <form id="studio-import" class="card">
        <h2>Impor CSV dari Google Sheets</h2>
        <label>File CSV<input type="file" name="csv" accept=".csv,text/csv" required></label>
        <button>Impor sebagai draf</button>
      </form>
      <div id="studio-items"></div>
      <form id="studio-score" class="card">
        <h2>Catat skor terverifikasi</h2>
        <label>Musim<input name="season" maxlength="60" required></label>
        <label>UUID peserta<input name="user_id" required></label>
        <label>Alias publik<input name="public_alias" maxlength="32" required></label>
        <label>Skor<input name="score" type="number" min="0" max="550" required></label>
        <label><input type="checkbox" required> Skor sudah diverifikasi secara independen dan peserta setuju tampil dengan alias.</label>
        <button>Simpan skor League</button>
      </form>`;
    const notice = $('studio-status'), list = $('studio-items');
    const studioAccount = user.id;
    const stillAdminSession = () => user?.id === studioAccount && admin;
    function runAction(button, action) {
      return async event => {
        event?.preventDefault();
        if (!stillAdminSession()) return;
        button.disabled = true;
        notice.textContent = 'Menyimpan…';
        try {
          await action();
          notice.textContent = 'Perubahan tersimpan.';
        } catch (error) {
          notice.textContent = error.message;
        } finally {
          button.disabled = false;
        }
      };
    }
    async function refresh() {
      const rows = await allContent(false);
      if (!list.isConnected) return;
      list.innerHTML = '<h2>Materi dan soal</h2>';
      for (const row of rows) {
        const p = readContent(row);
        const card = document.createElement('div');
        card.className = 'card';
        card.innerHTML = '<b>' + esc(p?.title ?? p?.question ?? 'Konten belum valid') + '</b><p>'
          + (row.published ? 'Terbit' : 'Draf') + '</p>';
        const toggle = document.createElement('button');
        toggle.textContent = row.published ? 'Tarik publikasi' : 'Terbitkan';
        toggle.disabled = !row.published && !p;
        toggle.onclick = runAction(toggle, async () => {
          await result(client.from('aesen_content').update({ published: !row.published })
            .eq('id', row.id).select('id').single());
          await refresh();
        });
        card.append(toggle);
        list.append(card);
      }
    }
    function bind(id, action) {
      const form = $(id);
      form.onsubmit = runAction(form.querySelector('button'), async () => {
        await action(Object.fromEntries(new FormData(form)));
        form.reset();
      });
    }
    bind('studio-lesson', async fields => {
      await result(client.from('aesen_content').insert(contentItem({ ...fields, kind: 'lesson' })));
      await refresh();
    });
    bind('studio-import', async ({ csv }) => {
      if (csv.size > 2000000) throw new Error('Ukuran CSV maksimal 2 MB.');
      const rows = csvRows(await csv.text());
      if (!stillAdminSession()) throw new Error('Sesi akun berubah. Ulangi impor.');
      if (rows.length > 500) throw new Error('Maksimal 500 baris per impor.');
      const items = rows.map((fields, index) => {
        try { return contentItem(fields); }
        catch (error) { throw new Error('Baris data ' + (index + 1) + ' · ' + error.message); }
      });
      await result(client.from('aesen_content').insert(items));
      await refresh();
    });
    bind('studio-score', async fields => {
      const row = { ...fields, score: Number(fields.score), season: fields.season.trim() };
      await result(client.from('aesen_league_results').upsert(row, { onConflict: 'season,user_id' }));
    });
    refresh().catch(error => { notice.textContent = error.message; });
  }

  nav = () => {
    $('nav').replaceChildren(...names.map(name => {
      const button = document.createElement('button');
      button.className = page === name ? 'active' : '';
      button.textContent = name;
      button.onclick = () => go(name);
      return button;
    }));
  };

  render = () => {
    nav();
    if (page === 'Akun') accountPage();
    else if (page === 'Admin Studio') studioPage();
    else if (page === 'Konten Cloud') cloudContent();
    else if (page === 'AESEN League') leaguePage();
    else renderLearning();
  };
  render();
  const sdk = document.createElement('script');
  sdk.src = sdkUrl;
  sdk.crossOrigin = 'anonymous';
  sdk.onload = () => {
    client = window.supabase.createClient(projectUrl, publishableKey);
    client.auth.onAuthStateChange((_event, authSession) => {
      setTimeout(() => switchUser(authSession?.user ?? null), 0);
    });
    if (page === 'Konten Cloud') render();
  };
  sdk.onerror = () => status('Mode lokal. Sambungkan ke internet dan muat ulang untuk menggunakan akun.');
  document.head.append(sdk);
  window.addEventListener('online', () => sync());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') sync();
  });
})();


