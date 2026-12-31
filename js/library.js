// 照片库就是仓库里的 photos 文件夹：
//   photos/index.json   所有编号
//   photos/编号.json     算好的填色题
//   photos/编号.jpg      照片
// 网页随机抽题时只读前两样，照片到快填完才取。
// 往里放照片要用 GitHub 令牌，令牌只存在上传者自己的设备上。

// 网址是 zoeyw061.github.io/仓库名/，直接从里面认，仓库再改名也不用动代码
const folder = location.hostname.endsWith('.github.io') && location.pathname.split('/')[1];
export const REPO_NAME = folder || 'ESTINT';
const REPO = `ZoeyW061/${REPO_NAME}`, BRANCH = 'main';
const KEY = 'paint-to-reveal-token'; // 旧名字，改了的话已经存好的令牌就找不到了

export const photoURL = (id) => `photos/${id}.jpg`;

async function get(path, cache = 'default') {
  const res = await fetch(`photos/${path}`, { cache });
  if (!res.ok) throw new Error(`${path} ${res.status}`);
  return res.json();
}
export const getPuzzle = (id) => get(`${id}.json`);

// 先从没画过的里面抽；都画过了就重新来一轮，只是不连着抽到同一张
export async function drawOne(seen, last) {
  const all = await get('index.json', 'no-cache');
  const fresh = all.filter((id) => !seen.includes(id) && id !== last), rest = all.filter((id) => id !== last);
  const from = fresh.length ? fresh : rest.length ? rest : all;
  const id = from[Math.floor(Math.random() * from.length)];
  return { id, again: !fresh.length, packed: await getPuzzle(id) };
}

// ---------- 令牌 ----------

export const token = {
  get() { try { return localStorage.getItem(KEY); } catch { return null; } },
  set(v) { try { if (v) localStorage.setItem(KEY, v); else localStorage.removeItem(KEY); } catch { /* 无痕窗口：这次能用，下次再贴 */ } this.now = v; },
  now: null,
};

// 令牌页面的大部分选项可以预先填好，只有“选哪个仓库”必须自己点
export const TOKEN_PAGE = `https://github.com/settings/personal-access-tokens/new?${new URLSearchParams({ name: `${REPO_NAME} photos`, description: 'Add photos to the coloring game', target_name: REPO.split('/')[0], expires_in: '366', contents: 'write' })}`;

async function api(method, path, body) {
  for (let turn = 0; ; turn++) {
    let res;
    try {
      res = await fetch(`https://api.github.com/repos/${REPO}/git/${path}`, {
        method, cache: 'no-store', body: body && JSON.stringify(body),
        headers: { accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', authorization: `Bearer ${token.now || token.get()}` },
      });
    } catch { throw Object.assign(new Error('network'), { status: 0 }); }
    if (res.ok) return res.json();
    // 一口气传太多，GitHub 会让人歇一会儿；这和令牌不对都可能是 403，要分清
    const slow = res.status === 429 || (res.status === 403 && /rate limit/i.test(await res.text()));
    if (!slow || turn >= 2) throw Object.assign(new Error(`${method} ${path} ${res.status}`), { status: slow ? 429 : res.status });
    await new Promise((r) => setTimeout(r, Math.min(90, +res.headers.get('retry-after') || 60) * 1000));
  }
}

// 令牌不对、过期、或者没给这个仓库的写权限
export const badToken = (e) => [401, 403, 404].includes(e.status);

// 试着写一小段没人引用的内容，能写进去才算数
export const checkToken = () => api('POST', 'blobs', { content: 'ok', encoding: 'utf-8' });

export async function putFile(blob) {
  const url = await new Promise((ok, no) => {
    const r = new FileReader();
    r.onload = () => ok(r.result); r.onerror = () => no(r.error);
    r.readAsDataURL(blob);
  });
  return (await api('POST', 'blobs', { content: url.slice(url.indexOf(',') + 1), encoding: 'base64' })).sha;
}

// 一次提交，改好照片和编号表。add: [{id, photo, puzzle}]（后两个是 putFile 的结果），remove: [id]
export async function commit({ add = [], remove = [] }) {
  const count = add.length || remove.length;
  for (let turn = 0; ; turn++) {
    const head = (await api('GET', `ref/heads/${BRANCH}`)).object.sha;
    const base = (await api('GET', `commits/${head}`)).tree.sha;
    const files = new Set((await api('GET', `trees/${base}?recursive=1`)).tree.map((f) => f.path));
    const has = (id) => files.has(`photos/${id}.jpg`) && files.has(`photos/${id}.json`);
    // 编号表每次都照着文件夹里真有的文件重写，手动删过照片也不会出错
    const old = [...files].map((p) => /^photos\/([0-9a-f]+)\.jpg$/.exec(p)?.[1]).filter((id) => id && has(id) && !remove.includes(id));
    const ids = [...new Set([...old, ...add.map((a) => a.id)])];
    const entry = (path, more) => ({ path, mode: '100644', type: 'blob', ...more });
    const tree = await api('POST', 'trees', { base_tree: base, tree: [
      ...add.flatMap((a) => [entry(`photos/${a.id}.jpg`, { sha: a.photo }), entry(`photos/${a.id}.json`, { sha: a.puzzle })]),
      ...remove.flatMap((id) => [`photos/${id}.jpg`, `photos/${id}.json`]).filter((p) => files.has(p)).map((p) => entry(p, { sha: null })),
      entry('photos/index.json', { content: `${JSON.stringify(ids)}\n` }),
    ] });
    const made = await api('POST', 'commits', { message: `${add.length ? 'Add' : 'Remove'} ${count} photo${count > 1 ? 's' : ''}`, tree: tree.sha, parents: [head] });
    try {
      await api('PATCH', `refs/heads/${BRANCH}`, { sha: made.sha });
      return ids.length;
    } catch (e) { // 别的设备刚好也在传，重来一次
      if (turn >= 3 || ![409, 422].includes(e.status)) throw e;
      await new Promise((r) => setTimeout(r, 400 * (turn + 1)));
    }
  }
}
