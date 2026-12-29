// 秘密的上传窗口。
// 数字密码只是门帘：网页是公开的，懂行的人掀得开。真正的锁是 GitHub 令牌，
// 它只存在上传者自己的设备上，没有它，就算猜对密码也放不进照片。
import { pack, DEFAULTS } from './segment.js';
import { askWorker, loadImage, toCanvas } from './engine.js';
import { badToken, checkToken, commit, putFile, REPO_NAME, token, TOKEN_PAGE } from './library.js';

const $ = (id) => document.getElementById(id);
const vault = $('vault'), gate = $('gate'), pass = $('pass'), shelf = $('shelf'), keys = $('keys'), dots = $('dots'), msg = $('gate-msg'), queue = $('queue');
const PAINT = ['#d8727c', '#e6a463', '#8fa9cf', '#789262', '#8c6f9b', '#c9b037', '#5aa4ae', '#b35c44'];

const LOCK = '0c16c187305c6336ab876123e6decdb3112d0ab9ecd2b34b04855b0d3a3a5193';
let typed = '', armed = false, asking = false, busy = 0;
const jobs = [];

for (const k of ['1', '2', '3', '4', '5', '6', '7', '8', '9', '退格', '0', '好']) {
  const b = document.createElement('button');
  b.type = 'button'; b.textContent = k;
  if (k.length > 1 || k === '好') b.className = 'word';
  b.onclick = (e) => { if (armed || !e.detail) press(k); };
  keys.append(b);
}
// 长按打开窗口后松手的那一下，不算按键
vault.addEventListener('pointerdown', () => { armed = true; }, true);

function press(k) {
  if (asking || gate.hidden) return;
  if (k === '好') return submit();
  typed = k === '退格' ? typed.slice(0, -1) : (typed + k).slice(0, 12);
  msg.textContent = '';
  showDots();
}

function showDots() {
  dots.replaceChildren(...[...typed].map((_, i) => { const d = document.createElement('i'); d.style.background = PAINT[i % PAINT.length]; return d; }));
  dots.setAttribute('aria-label', typed ? `已输入 ${typed.length} 位` : '还没输入');
}

vault.addEventListener('keydown', (e) => {
  if (gate.hidden || e.ctrlKey || e.metaKey) return;
  if (/^\d$/.test(e.key)) press(e.key); else if (e.key === 'Backspace') press('退格'); else if (e.key === 'Enter' && !e.target.closest('button')) press('好'); else return;
  e.preventDefault();
});

async function fits(password) {
  const bytes = (s) => new TextEncoder().encode(s);
  const k = await crypto.subtle.importKey('raw', bytes(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: bytes('paint-to-reveal'), iterations: 600000 }, k, 256);
  return [...new Uint8Array(bits)].map((b) => b.toString(16).padStart(2, '0')).join('') === LOCK;
}

async function submit() {
  if (!typed) return;
  asking = true; keys.classList.add('wait');
  const ok = await fits(typed);
  asking = false; keys.classList.remove('wait');
  typed = ''; showDots();
  if (ok) return show(token.get() || token.now ? 'shelf' : 'pass');
  dots.classList.remove('no'); void dots.offsetWidth; dots.classList.add('no');
  msg.textContent = '密码不对';
}

function show(which) {
  gate.hidden = which !== 'gate'; pass.hidden = which !== 'pass'; shelf.hidden = which !== 'shelf';
  if (which === 'gate') { typed = ''; msg.textContent = ''; showDots(); dots.focus(); } // 焦点不落在按键上，电脑上敲完数字按回车就能提交
  if (which === 'pass') { $('token').value = ''; $('token-msg').textContent = ''; }
}

// ---------- 令牌（每台设备只要贴一次）----------

$('token-page').href = TOKEN_PAGE;
$('repo-name').textContent = REPO_NAME;
$('token-form').onsubmit = async (e) => {
  e.preventDefault();
  const value = $('token').value.trim(), btn = $('token-ok');
  if (!value) return;
  btn.disabled = true; btn.textContent = '正在试';
  token.now = value;
  try { await checkToken(); token.set(value); show('shelf'); run(); } catch (err) {
    token.now = null;
    $('token-msg').textContent = badToken(err) ? `这个令牌不能往仓库里写。检查一下有没有选中 ${REPO_NAME}` : '连不上 GitHub，过一会儿再试';
  }
  btn.disabled = false; btn.textContent = '存在这台设备上';
};
$('forget').onclick = () => { if (!busy) { token.set(null); show('pass'); } };

export function openVault() {
  if (vault.open) return;
  armed = false;
  vault.showModal();
  show('gate');
}

const shut = () => { if (!busy) vault.close(); };
vault.querySelectorAll('[data-close]').forEach((b) => { b.onclick = shut; });
vault.addEventListener('cancel', (e) => { if (busy) e.preventDefault(); });
vault.addEventListener('close', () => { // 一关窗就重新锁上，预览也丢掉
  jobs.splice(0).forEach((j) => URL.revokeObjectURL(j.thumb));
  queue.replaceChildren();
});
addEventListener('beforeunload', (e) => { if (busy) e.preventDefault(); });

// ---------- 上传 ----------

$('file').onchange = (e) => { addFiles(e.target.files); e.target.value = ''; };
const drop = $('drop');
for (const t of ['dragenter', 'dragover']) drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.add('over'); });
for (const t of ['dragleave', 'drop']) drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.remove('over'); });
drop.addEventListener('drop', (e) => addFiles(e.dataTransfer.files));

function addFiles(files) {
  for (const file of files) {
    const li = document.createElement('li'), img = new Image(), text = document.createElement('span'), btn = document.createElement('button');
    img.alt = ''; btn.type = 'button'; btn.hidden = true;
    li.append(img, text, btn);
    queue.append(li);
    const job = { file, li, img, text, btn, id: null, photo: '', puzzle: '', cells: 0, thumb: '' };
    jobs.push(job);
    state(job, 'wait', '排队中');
  }
  run();
}

function state(job, name, text, action, onclick) {
  job.li.dataset.state = name; job.text.textContent = text;
  job.btn.hidden = !action; job.btn.textContent = action || ''; job.btn.onclick = onclick || null;
}

const setBusy = (v) => { busy = v; $('lock').disabled = $('forget').disabled = !!v; $('lock').textContent = v ? '正在上传' : '锁好离开'; };

// 照片一张张传上去，全部传完再一次性放进库里
async function run() {
  if (busy) return;
  setBusy(1);
  try {
    for (let job; (job = jobs.find((j) => j.li.dataset.state === 'wait'));) {
      job.li.scrollIntoView({ block: 'nearest' });
      await send(job);
    }
    const ready = jobs.filter((j) => j.li.dataset.state === 'sent');
    if (ready.length) {
      ready.forEach((j) => state(j, 'sent', '正在放进照片库'));
      try {
        await commit({ add: ready });
        ready.forEach((j) => state(j, 'done', `放进去了，${j.cells} 格`, '撤回', () => undo(j)));
      } catch (e) {
        ready.forEach((j) => state(j, 'bad', '没放进去', '重试', () => { state(j, 'sent', '排队中'); run(); }));
        throw e;
      }
    }
  } catch (e) {
    console.error(e);
    if (badToken(e)) { token.set(null); show('pass'); $('token-msg').textContent = '令牌过期或失效了，换一个新的'; }
  }
  setBusy(0);
}

async function send(job) {
  let im;
  const url = URL.createObjectURL(job.file);
  try { im = await loadImage(url); } catch { return state(job, 'bad', '这张打不开，换 JPG 或 PNG 试试'); } finally { URL.revokeObjectURL(url); }
  try {
    if (!job.thumb) { job.thumb = URL.createObjectURL(await jpeg(toCanvas(im, 160), 0.8)); job.img.src = job.thumb; }
    state(job, 'busy', '正在分格子');
    const c = toCanvas(im, 960), { data, width, height } = c.getContext('2d').getImageData(0, 0, c.width, c.height);
    const puzzle = await askWorker({ image: { data, width, height }, options: { ...DEFAULTS, seed: 1 + Math.floor(Math.random() * 9999) } });
    if (puzzle.regions.length < 8) return state(job, 'bad', '这张太单调了，分不出几格');
    job.cells = puzzle.regions.length;
    state(job, 'busy', '正在上传');
    // 重新画一遍再存：照片变小，拍摄地点之类的隐藏信息也就没了
    job.photo = await putFile(await jpeg(toCanvas(im, 1600), 0.86));
    job.puzzle = await putFile(new Blob([JSON.stringify(pack(puzzle))]));
    job.id ||= [...crypto.getRandomValues(new Uint8Array(6))].map((b) => b.toString(16).padStart(2, '0')).join('');
    state(job, 'sent', '传好了');
  } catch (e) {
    state(job, badToken(e) ? 'wait' : 'bad', badToken(e) ? '排队中' : '没传上去', badToken(e) ? '' : '重试', () => { state(job, 'wait', '排队中'); run(); });
    if (badToken(e)) throw e; // 换好令牌后从这张接着传
    console.error(e);
  }
}

const jpeg = (canvas, q) => new Promise((ok, no) => canvas.toBlob((b) => (b ? ok(b) : no(new Error('jpeg'))), 'image/jpeg', q));

async function undo(job) {
  if (busy) return;
  setBusy(1); state(job, 'busy', '正在撤回');
  try { await commit({ remove: [job.id] }); state(job, 'gone', '已撤回'); } catch (e) {
    console.error(e);
    state(job, 'done', '没撤回成功', '撤回', () => undo(job));
  }
  setBusy(0);
  run(); // 撤回的时候可能又选了新照片
}
