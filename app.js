// 同學不需要修改這個檔案
const $ = (id) => document.getElementById(id);

// 免費模型：前一個忙線或太慢時，會自動換下一個
const MODELS = [
  "nvidia/nemotron-3-ultra-550b-a55b:free",
  "nvidia/nemotron-3.5-super-vl:free",
  "nvidia/nemotron-3.5-lightning:free",
  "google/gemma-4-31b-it:free",
  "openrouter/free",
];
const WAIT_SECONDS = 35;
const KEY = "cnu_openrouter_key";
const LOG = "cnu_log_" + location.pathname;

const store = {
  get(k) { try { return localStorage.getItem(k) || ""; } catch { return ""; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* 無痕模式等情況 */ } },
  del(k) { try { localStorage.removeItem(k); } catch { /* 同上 */ } },
};

let model = null, stream = null, best = null, running = false;

function problem(text) { $("problem").hidden = !text; $("problem").textContent = text; }

// 主題顏色：太淺的顏色會自動調深，讓文字看得清楚
function setColor(code) {
  const m = /^#?([0-9a-f]{6})$/i.exec((code || "").trim());
  if (!m) return;
  let rgb = [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16));
  const light = (c) => c.map((v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; })
    .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
  while (1.05 / (light(rgb) + 0.05) < 4.9) rgb = rgb.map((v) => Math.floor(v * 0.95));
  document.documentElement.style.setProperty("--main", `rgb(${rgb.join(",")})`);
}

// ---------- 啟動 ----------
if (typeof CONFIG === "undefined") {
  problem("config.js 有錯誤，網頁無法讀取設定。\n請檢查：引號 \" 是否成對、每一行最後的逗號是否還在。");
  document.querySelectorAll("button, input").forEach((e) => (e.disabled = true));
} else {
  setColor(CONFIG.主題顏色);
  $("appName").textContent = document.title = CONFIG.App名稱 || "AI 小幫手";
  $("owner").textContent = "學號：" + (CONFIG.學號 || "未填寫");
  $("where").textContent = CONFIG.紀錄網址
    ? "紀錄會存在兩個地方：這台裝置的瀏覽器，以及全班共用的雲端試算表。照片不會被儲存。"
    : "紀錄存在這台裝置的瀏覽器裡，換一台裝置就看不到。照片不會被儲存。";
  showKeyState();
  drawLog();
  loadModel();
}

// ---------- 1 看：Teachable Machine ----------
async function loadModel() {
  let url = (CONFIG.模型連結 || "").trim();
  if (!url) {
    problem("還沒有設定模型。\n請到 config.js，把 Teachable Machine 的連結貼在「模型連結」的引號裡面。");
    return;
  }
  if (!url.endsWith("/")) url += "/";
  $("seeStatus").textContent = "正在載入模型…";
  try {
    model = await tmImage.load(url + "model.json", url + "metadata.json");
    $("seeStatus").textContent = "模型已載入，可辨識：" + model.getClassLabels().join("、");
    if (!$("photo").hidden) look($("photo"));
  } catch (e) {
    console.error(e);
    $("seeStatus").textContent = "";
    problem("模型載入失敗。\n請檢查：連結是否完整（以 https://teachablemachine.withgoogle.com/models/ 開頭），以及匯出時是否按過「Upload my model」。");
  }
}

async function look(el) {
  if (!model) return;
  const list = await model.predict(el);
  best = list.reduce((a, b) => (b.probability > a.probability ? b : a));
  $("result").textContent = `${best.className}（${Math.round(best.probability * 100)}%）`;
  $("bars").replaceChildren(...list.map((p) => {
    const pct = Math.round(p.probability * 100);
    const box = document.createElement("div"); box.className = "bar";
    const head = document.createElement("div");
    const name = document.createElement("span"); name.textContent = p.className;
    const val = document.createElement("span"); val.textContent = pct + "%";
    head.append(name, val);
    const track = document.createElement("i"), fill = document.createElement("b");
    fill.style.width = pct + "%"; track.append(fill);
    box.append(head, track);
    return box;
  }));
}

function stopCamera() {
  running = false;
  if (stream) stream.getTracks().forEach((t) => t.stop());
  stream = null;
  $("video").hidden = true;
  $("camBtn").textContent = "開啟相機";
}

async function startCamera() {
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false });
  } catch (e) {
    $("seeStatus").textContent = e.name === "NotAllowedError"
      ? "相機權限被拒絕。請按網址列左邊的圖示，將「相機」改為允許，再重新整理。"
      : "無法開啟相機。請確認其他程式沒有正在使用相機，或改用「上傳照片」。";
    return;
  }
  const v = $("video");
  v.srcObject = stream;
  await v.play();
  v.hidden = false; $("photo").hidden = true; $("empty").hidden = true;
  $("camBtn").textContent = "關閉相機";
  running = true;
  while (running) {
    await look(v);
    await new Promise((r) => setTimeout(r, 250));
  }
}

$("camBtn").onclick = () => {
  if (stream) { stopCamera(); $("empty").hidden = false; } else startCamera();
};

$("file").onchange = (e) => {
  const f = e.target.files[0];
  if (!f) return;
  stopCamera();
  const img = $("photo");
  if (model) { best = null; $("result").textContent = "辨識中…"; }
  img.onload = () => { URL.revokeObjectURL(img.src); look(img); };
  img.src = URL.createObjectURL(f);
  img.hidden = false; $("empty").hidden = true;
  e.target.value = "";
};

// ---------- 2 想：LLM ----------
function cleanKey(t) {
  const m = t.match(/sk-or-v1-[A-Za-z0-9]+/);
  return m ? m[0] : "";
}

function showKeyState() {
  const has = !!store.get(KEY);
  $("keyState").textContent = has ? "已連接" : "尚未連接";
  $("keyBox").open = !has;
}

$("saveKey").onclick = async () => {
  const k = cleanKey($("key").value);
  if (!k) { $("keyState").textContent = "格式不對，金鑰以 sk-or-v1- 開頭"; return; }
  $("keyState").textContent = "測試中…";
  try {
    const r = await fetch("https://openrouter.ai/api/v1/key", { headers: { Authorization: "Bearer " + k } });
    if (!r.ok) { $("keyState").textContent = "金鑰無效，請重新複製完整的金鑰"; return; }
    store.set(KEY, k);
    $("key").value = "";
    showKeyState();
  } catch { $("keyState").textContent = "無法連線，請檢查網路"; }
};

$("clearKey").onclick = () => { store.del(KEY); $("key").value = ""; showKeyState(); };

function errorText(status) {
  if (status === 401) return "金鑰無效或已刪除。請重新貼上金鑰。";
  if (status === 402) return "這個金鑰的額度不足。請確認使用的是免費模型。";
  if (status === 404) return "找不到可用的免費模型。請到 OpenRouter 的 Settings → Privacy，允許使用免費模型。";
  if (status === 408) return "等待太久沒有回應。請再按一次。";
  if (status === 429) return "免費模型目前忙線，或今天的次數已用完。請等一分鐘再試。";
  return "AI 暫時沒有回應（代碼 " + status + "）。請稍後再試。";
}

async function askAI(k, message, onTry) {
  let status = 0;
  for (let i = 0; i < MODELS.length; i++) {
    onTry(i + 1);
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), WAIT_SECONDS * 1000);
    try {
      const r = await fetch("https://openrouter.ai/api/v1/chat/completions", {
        method: "POST",
        signal: stop.signal,
        headers: { Authorization: "Bearer " + k, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: MODELS[i],
          messages: [
            { role: "system", content: CONFIG.AI角色 + "請用繁體中文回答，最多三句話，不要使用符號標記。不做醫療診斷。" },
            { role: "user", content: message },
          ],
        }),
      });
      status = r.status;
      if (r.ok) {
        const text = (await r.json()).choices?.[0]?.message?.content?.trim();
        if (text) return text;
        status = 503;
      }
    } catch (e) {
      if (e.name !== "AbortError") throw e;
      status = 408;
    } finally {
      clearTimeout(timer);
    }
    if (status === 401 || status === 402) break;
  }
  throw new Error(errorText(status));
}

function answer(kind, badge, text) {
  $("answerBox").hidden = false;
  $("badge").className = "badge " + kind;
  $("badge").textContent = badge;
  $("answer").textContent = text;
}

$("askBtn").onclick = async () => {
  if (!best) { answer("err", "還不能回答", "請先開啟相機或上傳照片，讓網頁認出物品。"); return; }
  const label = best.className, pct = Math.round(best.probability * 100);
  const k = store.get(KEY);
  if (!k) {
    const text = (CONFIG.預設說明 || {})[label] || "這是「" + label + "」。想換成自己的介紹，請到 config.js 的「預設說明」加上這個名稱。";
    answer("", "預設說明（尚未連接 AI）", text);
    addLog(label, pct, "預設說明", text);
    return;
  }
  $("askBtn").disabled = true;
  const message = `影像辨識結果是「${label}」，信心值 ${pct}%。問題：${$("question").value.trim()}`;
  $("sent").textContent = "送給 AI 的內容（只有文字，沒有照片）：" + message;
  try {
    const text = await askAI(k, message, (n) =>
      answer("", "AI 思考中…", n === 1 ? "請稍候，約 5 到 30 秒" : "前一個免費模型忙線，正在詢問第 " + n + " 個模型…"));
    answer("ai", "AI 即時回答", text);
    addLog(label, pct, "AI", text);
  } catch (e) {
    answer("err", "沒有成功", e instanceof TypeError ? "無法連線，請檢查網路。" : e.message);
  }
  $("askBtn").disabled = false;
};

// ---------- 3 記：紀錄 ----------
function readLog() { try { return JSON.parse(store.get(LOG)) || []; } catch { return []; } }

function drawLog() {
  const rows = readLog();
  $("log").replaceChildren(...rows.map((r) => {
    const tr = document.createElement("tr");
    r.forEach((c) => { const td = document.createElement("td"); td.textContent = c; tr.append(td); });
    return tr;
  }));
}

function addLog(label, pct, source, text) {
  const time = new Date().toLocaleString("zh-TW", { hour12: false });
  store.set(LOG, JSON.stringify([[time, label, pct + "%", source, text], ...readLog()].slice(0, 30)));
  drawLog();
  if (CONFIG.紀錄網址) {
    fetch(CONFIG.紀錄網址, {
      method: "POST", mode: "no-cors", headers: { "Content-Type": "text/plain" },
      body: JSON.stringify({ id: CONFIG.學號, app: CONFIG.App名稱, label, pct, source, text }),
    }).catch(() => {});
  }
}

$("clearLog").onclick = () => { store.del(LOG); drawLog(); };
