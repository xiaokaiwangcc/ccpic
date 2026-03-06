const $ = (id) => document.getElementById(id);

// ── State ──────────────────────────────────────────────────────────────────
let selectedFiles = [];
let previewUrls = [];  // sparse array, indexed by file position
let results = [];
let modalBlobUrl = null;
let historyThumbUrls = [];
let activeModalIndex = -1; // which result cell is open in the modal
let historyItems = [];     // flat list for history navigation
let activeHistoryIndex = -1;

// ── Style Presets ──────────────────────────────────────────────────────────
const STYLE_PRESETS = [
  { label: '吉卜力', prompt: '将此照片转换为可爱温暖的卡通插画风格，保持原始照片的构图和主体内容，使用明亮活泼的卡通动漫色彩和流畅线条，画风参考吉卜力动画电影，细节丰富，光影柔和' },
  { label: '赛博朋克', prompt: '将此照片转换为赛博朋克风格，保持原始构图和主体，使用霓虹灯色彩、深蓝紫色调、科技感光效和未来主义元素' },
  { label: '水彩画', prompt: '将此照片转换为精美水彩画风格，保持原始构图和主体，使用柔和的水彩渲染、自然的颜色晕染和纸张质感' },
  { label: '油画', prompt: '将此照片转换为古典油画风格，保持原始构图和主体，使用厚重笔触、丰富色彩层次和光影效果，参考印象派画风' },
  { label: '素描', prompt: '将此照片转换为精细铅笔素描风格，保持原始构图和主体，使用黑白铅笔线条、细腻的阴影和明暗对比' },
  { label: '像素风', prompt: '将此照片转换为像素艺术风格，保持原始构图和主体，使用像素化的表现方式、复古游戏感的色彩和简洁的像素块' },
  { label: '3D渲染', prompt: '将此照片转换为3D卡通渲染风格，保持原始构图和主体，使用光滑的3D建模质感、柔和的光照和皮克斯动画风格' },
];

// ── IndexedDB ──────────────────────────────────────────────────────────────
const DB_NAME = 'ccpic';
const DB_VER = 1;
const STORE = 'history';

function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VER);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        const store = db.createObjectStore(STORE, { keyPath: 'id', autoIncrement: true });
        store.createIndex('timestamp', 'timestamp');
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function addHistory(entry) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).add(entry);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function getAllHistory() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readonly');
    const index = tx.objectStore(STORE).index('timestamp');
    const req = index.openCursor(null, 'prev');
    const items = [];
    req.onsuccess = () => {
      const cursor = req.result;
      if (cursor) { items.push(cursor.value); cursor.continue(); }
      else resolve(items);
    };
    req.onerror = () => reject(req.error);
  });
}

async function clearAllHistory() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

// ── Helpers ────────────────────────────────────────────────────────────────
function showSection(id) {
  ['uploadSection', 'workSection', 'errorSection'].forEach((s) => {
    $(s).classList.toggle('hidden', s !== id);
  });
}

function timeAgo(ts) {
  const d = Date.now() - ts;
  if (d < 60000) return '刚刚';
  if (d < 3600000) return Math.floor(d / 60000) + ' 分钟前';
  if (d < 86400000) return Math.floor(d / 3600000) + ' 小时前';
  return Math.floor(d / 86400000) + ' 天前';
}

function dateLabel(ts) {
  const now = new Date();
  const date = new Date(ts);
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfYesterday = startOfToday - 86400000;
  const dayOfWeekStart = startOfToday - now.getDay() * 86400000;

  if (ts >= startOfToday) return '今天';
  if (ts >= startOfYesterday) return '昨天';
  if (ts >= dayOfWeekStart) {
    return ['周日','周一','周二','周三','周四','周五','周六'][date.getDay()];
  }
  if (date.getFullYear() === now.getFullYear()) {
    return `${date.getMonth() + 1}月${date.getDate()}日`;
  }
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;
}

function groupByDate(items) {
  const groups = [];
  const map = new Map();
  for (const item of items) {
    const label = dateLabel(item.timestamp);
    if (!map.has(label)) {
      const group = { label, items: [] };
      map.set(label, group);
      groups.push(group);
    }
    map.get(label).items.push(item);
  }
  return groups;
}

function canPreview(name) {
  return /\.(jpg|jpeg|png|webp|gif)$/i.test(name);
}

function revokePreviewUrls() {
  previewUrls.forEach((u) => { if (u) URL.revokeObjectURL(u); });
  previewUrls = [];
}

// ── File Selection ─────────────────────────────────────────────────────────
function handleFiles(fileList) {
  const imgs = [...fileList].filter(f =>
    f.type.startsWith('image/') || /\.(heic|heif)$/i.test(f.name)
  ).slice(0, 9);
  if (!imgs.length) return;

  revokePreviewUrls();
  selectedFiles = imgs;
  renderPreview();
}

function renderPreview() {
  const grid = $('previewGrid');
  grid.innerHTML = '';
  previewUrls = new Array(selectedFiles.length).fill(null);

  selectedFiles.forEach((file, i) => {
    const cell = document.createElement('div');
    cell.className = 'grid-cell';

    if (canPreview(file.name)) {
      const url = URL.createObjectURL(file);
      previewUrls[i] = url;
      cell.innerHTML = `<img src="${url}" alt="${file.name}">`;
    } else {
      cell.innerHTML = `<div class="cell-placeholder">📷<br><small>${file.name}</small></div>`;
    }
    grid.appendChild(cell);
  });

  $('fileCount').textContent = `已选 ${selectedFiles.length}/9 张`;
  $('filePreview').style.display = '';
  $('dropZone').style.display = 'none';
}

// ── Processing ─────────────────────────────────────────────────────────────
async function startProcessing() {
  if (!selectedFiles.length) return;

  showSection('workSection');
  results = new Array(selectedFiles.length).fill(null);

  const grid = $('workGrid');
  grid.innerHTML = '';

  selectedFiles.forEach((file, i) => {
    const cell = document.createElement('div');
    cell.className = 'grid-cell processing';
    cell.id = `cell-${i}`;

    if (previewUrls[i]) {
      cell.innerHTML = `<img src="${previewUrls[i]}">`;
    } else {
      cell.innerHTML = `<div class="cell-placeholder">📷</div>`;
    }
    cell.innerHTML += `<div class="cell-spinner"><div class="spinner-sm"></div></div>`;
    grid.appendChild(cell);
  });

  $('statusBar').style.display = '';
  $('doneActions').style.display = 'none';
  updateStatus(0, selectedFiles.length);

  const formData = new FormData();
  selectedFiles.forEach((f) => formData.append('images', f));

  try {
    const resp = await fetch('/api/process', { method: 'POST', body: formData });

    if (!resp.ok) {
      let errMsg = `服务器错误 (${resp.status})`;
      try { errMsg = (await resp.json()).error || errMsg; } catch {}
      throw new Error(errMsg);
    }

    let completed = 0;

    if (resp.body?.getReader) {
      const reader = resp.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop();

        for (const line of lines) {
          if (!line.trim()) continue;
          const result = JSON.parse(line);
          results[result.index] = result;
          completed++;
          updateStatus(completed, selectedFiles.length);
          updateCell(result);
        }
      }
    } else {
      const text = await resp.text();
      for (const line of text.split('\n')) {
        if (!line.trim()) continue;
        const result = JSON.parse(line);
        results[result.index] = result;
        completed++;
        updateCell(result);
      }
      updateStatus(completed, selectedFiles.length);
    }

    $('statusBar').style.display = 'none';
    $('doneActions').style.display = '';

    saveAllToHistory();

  } catch (err) {
    console.error(err);
    $('errorMsg').textContent = err.message || '处理失败';
    showSection('errorSection');
  }
}

function updateStatus(done, total) {
  $('statusText').textContent = `正在处理 ${done}/${total}...`;
}

function updateCell(result) {
  const cell = $(`cell-${result.index}`);
  if (!cell) return;

  cell.classList.remove('processing', 'error', 'done');

  // clean up old overlays
  cell.querySelectorAll('.cell-spinner, .cell-retry, .cell-download').forEach(el => el.remove());

  if (result.error) {
    cell.classList.add('error');
    const sp = document.createElement('div');
    sp.className = 'cell-spinner';
    sp.innerHTML = `<div class="cell-error-badge">✕</div>`;
    cell.appendChild(sp);

    const retryBtn = document.createElement('button');
    retryBtn.className = 'cell-retry';
    retryBtn.textContent = '重试';
    retryBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      retryOne(result.index);
    });
    cell.appendChild(retryBtn);
    cell.onclick = null;
    cell.style.cursor = '';
    return;
  }

  cell.classList.add('done');

  const img = cell.querySelector('img');
  if (img) img.src = result.imageUrl;

  // download button
  const dl = document.createElement('a');
  dl.className = 'cell-download';
  dl.href = result.imageUrl;
  dl.download = result.fileName;
  dl.textContent = '\u2193';
  dl.addEventListener('click', (e) => e.stopPropagation());
  cell.appendChild(dl);

  cell.style.cursor = 'pointer';
  cell.onclick = () => openCompareModal(result.index);
}

// ── Retry with custom prompt ───────────────────────────────────────────────
async function retryOne(index, customPrompt) {
  const file = selectedFiles[index];
  if (!file) return;

  const cell = $(`cell-${index}`);
  if (!cell) return;

  cell.classList.remove('error', 'done');
  cell.classList.add('processing');
  cell.querySelectorAll('.cell-retry, .cell-download').forEach(el => el.remove());

  let sp = cell.querySelector('.cell-spinner');
  if (!sp) {
    sp = document.createElement('div');
    sp.className = 'cell-spinner';
    cell.appendChild(sp);
  }
  sp.innerHTML = '<div class="spinner-sm"></div>';

  try {
    const formData = new FormData();
    formData.append('image', file);
    if (customPrompt) formData.append('prompt', customPrompt);

    const resp = await fetch('/api/retry', { method: 'POST', body: formData });
    if (!resp.ok) {
      let errMsg = `服务器错误 (${resp.status})`;
      try { errMsg = (await resp.json()).error || errMsg; } catch {}
      throw new Error(errMsg);
    }

    const data = await resp.json();
    const result = { ...data, index, fileName: data.fileName };
    results[index] = result;
    updateCell(result);

    try {
      const imgResp = await fetch(result.imageUrl);
      const blob = await imgResp.blob();
      await addHistory({ fileName: result.fileName, blob, timestamp: Date.now() });
      renderHistory();
    } catch {}

  } catch (err) {
    results[index] = { index, error: err.message || '重试失败' };
    updateCell(results[index]);
  }
}

// ── Save to History ────────────────────────────────────────────────────────
async function saveAllToHistory() {
  const successful = results.filter((r) => r && !r.error);
  for (const r of successful) {
    try {
      const resp = await fetch(r.imageUrl);
      const blob = await resp.blob();
      await addHistory({ fileName: r.fileName, blob, timestamp: Date.now() });
    } catch (e) {
      console.error('保存历史失败:', e);
    }
  }
  renderHistory();
}

// ── Download All ───────────────────────────────────────────────────────────
function downloadAll() {
  const ok = results.filter((r) => r && !r.error);
  ok.forEach((r, i) => {
    setTimeout(() => {
      const a = document.createElement('a');
      a.href = r.imageUrl;
      a.download = r.fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
    }, i * 300);
  });
}

// ── Modal ──────────────────────────────────────────────────────────────────
let modalMode = 'none'; // 'simple' | 'compare'

function getNavigableIndices() {
  const indices = [];
  for (let i = 0; i < results.length; i++) {
    if (results[i] && !results[i].error) indices.push(i);
  }
  return indices;
}

function updateIndicator() {
  const indicator = $('modalIndicator');
  if (modalMode === 'compare') {
    const nav = getNavigableIndices();
    const pos = nav.indexOf(activeModalIndex);
    if (pos < 0 || nav.length <= 1) { indicator.classList.add('hidden'); return; }
    indicator.textContent = `${pos + 1} / ${nav.length}`;
    indicator.classList.remove('hidden');
  } else if (modalMode === 'history') {
    if (historyItems.length <= 1) { indicator.classList.add('hidden'); return; }
    indicator.textContent = `${activeHistoryIndex + 1} / ${historyItems.length}`;
    indicator.classList.remove('hidden');
  } else {
    indicator.classList.add('hidden');
  }
}

function openSimpleModal(src, fileName) {
  activeModalIndex = -1;
  modalMode = 'simple';

  if (modalBlobUrl && modalBlobUrl !== src) URL.revokeObjectURL(modalBlobUrl);
  modalBlobUrl = src.startsWith('blob:') ? src : null;

  $('modalImage').src = src;
  $('modalImage').classList.remove('hidden');
  $('modalCompare').classList.add('hidden');
  $('modalRegen').classList.add('hidden');
  $('regenBtn').classList.add('hidden');
  updateIndicator();

  $('imageModal').classList.remove('hidden');
}

function openCompareModal(index) {
  activeModalIndex = index;
  modalMode = 'compare';
  const result = results[index];
  if (!result || result.error) return;

  if (modalBlobUrl) { URL.revokeObjectURL(modalBlobUrl); modalBlobUrl = null; }

  let origSrc = previewUrls[index];
  if (!origSrc && selectedFiles[index]) {
    origSrc = URL.createObjectURL(selectedFiles[index]);
    modalBlobUrl = origSrc;
  }
  $('modalOriginal').src = origSrc || '';
  $('modalOriginal').parentElement.style.display = origSrc ? '' : 'none';
  $('modalCartoon').src = result.imageUrl;

  $('modalImage').classList.add('hidden');
  $('modalCompare').classList.remove('hidden');
  $('modalRegen').classList.remove('hidden');
  $('regenBtn').classList.remove('hidden');
  updateIndicator();

  setActivePreset(0);
  $('imageModal').classList.remove('hidden');
}

function navigateModal(dir) {
  if (modalMode === 'compare') {
    const nav = getNavigableIndices();
    const pos = nav.indexOf(activeModalIndex);
    if (pos < 0) return;
    const next = pos + dir;
    if (next < 0 || next >= nav.length) return;
    closeModal();
    openCompareModal(nav[next]);
  } else if (modalMode === 'history') {
    const next = activeHistoryIndex + dir;
    if (next < 0 || next >= historyItems.length) return;
    closeModal();
    openHistoryModal(next);
  }
}

function openHistoryModal(index) {
  const item = historyItems[index];
  if (!item) return;

  activeHistoryIndex = index;
  activeModalIndex = -1;
  modalMode = 'history';

  if (modalBlobUrl) URL.revokeObjectURL(modalBlobUrl);
  modalBlobUrl = URL.createObjectURL(item.blob);

  $('modalImage').src = modalBlobUrl;
  $('modalImage').classList.remove('hidden');
  $('modalCompare').classList.add('hidden');
  $('modalRegen').classList.add('hidden');
  $('regenBtn').classList.add('hidden');
  updateIndicator();

  $('imageModal').classList.remove('hidden');
}

function openModalFromBlob(blob, fileName) {
  if (modalBlobUrl) URL.revokeObjectURL(modalBlobUrl);
  modalBlobUrl = URL.createObjectURL(blob);
  openSimpleModal(modalBlobUrl, fileName);
}

function closeModal() {
  $('imageModal').classList.add('hidden');
  $('modalImage').src = '';
  $('modalOriginal').src = '';
  $('modalCartoon').src = '';
  activeModalIndex = -1;
  activeHistoryIndex = -1;
  modalMode = 'none';
  if (modalBlobUrl) {
    URL.revokeObjectURL(modalBlobUrl);
    modalBlobUrl = null;
  }
}

// ── Style Presets UI ───────────────────────────────────────────────────────
function initStylePresets() {
  const container = $('regenStyles');
  STYLE_PRESETS.forEach((preset, i) => {
    const tag = document.createElement('button');
    tag.className = 'style-tag';
    tag.textContent = preset.label;
    tag.dataset.idx = i;
    tag.addEventListener('click', () => setActivePreset(i));
    container.appendChild(tag);
  });
}

function setActivePreset(idx) {
  $('regenStyles').querySelectorAll('.style-tag').forEach((el, i) => {
    el.classList.toggle('active', i === idx);
  });
  $('regenPrompt').value = STYLE_PRESETS[idx].prompt;
}

async function handleRegen() {
  if (activeModalIndex < 0) return;
  const prompt = $('regenPrompt').value.trim();
  if (!prompt) return;

  const idx = activeModalIndex;
  closeModal();
  await retryOne(idx, prompt);
}

// ── History ────────────────────────────────────────────────────────────────
async function renderHistory() {
  historyThumbUrls.forEach(URL.revokeObjectURL);
  historyThumbUrls = [];

  try {
    const items = await getAllHistory();
    historyItems = items;
    const section = $('historySection');

    if (!items.length) {
      section.style.display = 'none';
      return;
    }

    section.style.display = '';
    $('historyCount').textContent = items.length;

    const timeline = $('historyTimeline');
    timeline.innerHTML = '';

    const groups = groupByDate(items);
    let flatIndex = 0;

    groups.forEach((group) => {
      const groupEl = document.createElement('div');
      groupEl.className = 'timeline-group';

      const header = document.createElement('div');
      header.className = 'timeline-header';
      header.innerHTML = `<span class="timeline-dot"></span><span class="timeline-label">${group.label}</span><span class="timeline-count">${group.items.length} 张</span>`;
      groupEl.appendChild(header);

      const grid = document.createElement('div');
      grid.className = 'grid grid-history';

      group.items.forEach((item) => {
        const cell = document.createElement('div');
        cell.className = 'grid-cell history-cell';

        const url = URL.createObjectURL(item.blob);
        historyThumbUrls.push(url);

        const time = new Date(item.timestamp);
        const hhmm = `${String(time.getHours()).padStart(2,'0')}:${String(time.getMinutes()).padStart(2,'0')}`;

        cell.innerHTML = `
          <img src="${url}" alt="${item.fileName}">
          <div class="cell-meta">
            <span class="cell-meta-name">${item.fileName}</span>
            <span class="cell-meta-time">${hhmm}</span>
          </div>
        `;

        const idx = flatIndex++;
        cell.addEventListener('click', () => openHistoryModal(idx));
        grid.appendChild(cell);
      });

      groupEl.appendChild(grid);
      timeline.appendChild(groupEl);
    });
  } catch (e) {
    console.error('加载历史失败:', e);
  }
}

async function handleClearHistory() {
  if (!confirm('确定要清空所有历史记录吗？')) return;
  await clearAllHistory();
  renderHistory();
}

// ── Reset ──────────────────────────────────────────────────────────────────
function resetAll() {
  revokePreviewUrls();
  selectedFiles = [];
  results = [];
  $('fileInput').value = '';
  $('filePreview').style.display = 'none';
  $('dropZone').style.display = '';
  showSection('uploadSection');
}

// ── Events ─────────────────────────────────────────────────────────────────
$('selectBtn').addEventListener('click', () => $('fileInput').click());
$('fileInput').addEventListener('change', (e) => handleFiles(e.target.files));

const dropZone = $('dropZone');
dropZone.addEventListener('dragover', (e) => { e.preventDefault(); dropZone.classList.add('drag-over'); });
dropZone.addEventListener('dragleave', () => dropZone.classList.remove('drag-over'));
dropZone.addEventListener('drop', (e) => {
  e.preventDefault();
  dropZone.classList.remove('drag-over');
  handleFiles(e.dataTransfer.files);
});

$('convertBtn').addEventListener('click', startProcessing);
$('resetBtn').addEventListener('click', resetAll);
$('newBtn').addEventListener('click', resetAll);
$('retryBtn').addEventListener('click', () => showSection('uploadSection'));
$('downloadAllBtn').addEventListener('click', downloadAll);
$('clearHistoryBtn').addEventListener('click', handleClearHistory);

$('modalBackdrop').addEventListener('click', closeModal);
$('regenBtn').addEventListener('click', handleRegen);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeModal();
  if (e.key === 'ArrowLeft') navigateModal(-1);
  if (e.key === 'ArrowRight') navigateModal(1);
});

// ── 滑动浏览手势 ─────────────────────────────────────────────────────────
(function initSwipeNav() {
  const body = $('modalBody');
  let startX = 0, startY = 0, swiping = false;
  const THRESHOLD = 60;

  body.addEventListener('touchstart', (e) => {
    if (modalMode !== 'compare' && modalMode !== 'history') return;
    if (e.target.closest('.modal-regen, .style-tag, #regenBtn, #regenPrompt')) return;
    const t = e.touches[0];
    startX = t.clientX;
    startY = t.clientY;
    swiping = true;
  }, { passive: true });

  body.addEventListener('touchend', (e) => {
    if (!swiping) return;
    swiping = false;
    const t = e.changedTouches[0];
    const dx = t.clientX - startX;
    const dy = t.clientY - startY;
    if (Math.abs(dx) < THRESHOLD || Math.abs(dy) > Math.abs(dx)) return;
    navigateModal(dx < 0 ? 1 : -1);
  }, { passive: true });
})();

// ── 长按查看原图（手机端） ───────────────────────────────────────────────
(function initPeekOriginal() {
  const compare = $('modalCompare');
  let peeking = false;

  function startPeek(e) {
    if (activeModalIndex < 0) return;
    if (e.target.closest('.compare-tag')) return;
    e.preventDefault();
    peeking = true;
    compare.classList.add('peek-original');
  }

  function endPeek(e) {
    if (!peeking) return;
    e.preventDefault();
    peeking = false;
    compare.classList.remove('peek-original');
  }

  compare.addEventListener('touchstart', startPeek, { passive: false });
  compare.addEventListener('touchend', endPeek, { passive: false });
  compare.addEventListener('touchcancel', endPeek);
  compare.addEventListener('mousedown', startPeek);
  compare.addEventListener('mouseup', endPeek);
  compare.addEventListener('mouseleave', endPeek);

  compare.addEventListener('contextmenu', (e) => e.preventDefault());

  compare.style.webkitTouchCallout = 'none';
  compare.style.webkitUserSelect = 'none';
  compare.style.userSelect = 'none';
})();

// ── Init ───────────────────────────────────────────────────────────────────
initStylePresets();
renderHistory();
