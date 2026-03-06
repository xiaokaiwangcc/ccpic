require('dotenv').config();
const express = require('express');
const multer = require('multer');
const axios = require('axios');
const heicConvert = require('heic-convert');
const sharp = require('sharp');
const path = require('path');
const fs = require('fs/promises');

const app = express();
const PORT = process.env.PORT || 3000;
const ARK_API_KEY = process.env.ARK_API_KEY;
const ARK_MODEL_ID = process.env.ARK_MODEL_ID || '9e3216e0-8c2b-4f4c-b0c1-c5370de464ca';

const TEMP_DIR = path.join(__dirname, 'temp');
const UPLOADS_DIR = path.join(TEMP_DIR, 'uploads');
const PUBLIC_DIR = path.join(TEMP_DIR, 'public');
const FILE_TTL_MS = 30 * 60 * 1000;

const CARTOON_PROMPT =
  '将此照片转换为可爱温暖的卡通插画风格，保持原始照片的构图和主体内容，' +
  '使用明亮活泼的卡通动漫色彩和流畅线条，画风参考吉卜力动画电影，细节丰富，光影柔和';

const upload = multer({
  dest: UPLOADS_DIR,
  limits: { fileSize: 50 * 1024 * 1024 },
});

app.use(express.static(path.join(__dirname, 'public')));

app.use('/files', express.static(PUBLIC_DIR, {
  setHeaders(res, filePath) {
    if (filePath.endsWith('.jpg') || filePath.endsWith('.jpeg')) {
      res.setHeader('Content-Type', 'image/jpeg');
    } else if (filePath.endsWith('.png')) {
      res.setHeader('Content-Type', 'image/png');
    }
  },
}));

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, model: ARK_MODEL_ID });
});

const MAX_IMAGE_BYTES = 8 * 1024 * 1024; // 8MB (留 base64 膨胀余量，确保 API 端 <10MB)
const MAX_DIMENSION = 4096;

async function compressToLimit(inputBuffer) {
  let img = sharp(inputBuffer).rotate(); // auto-rotate by EXIF
  const meta = await img.metadata();

  const needsResize = (meta.width > MAX_DIMENSION || meta.height > MAX_DIMENSION);
  if (needsResize) {
    img = img.resize(MAX_DIMENSION, MAX_DIMENSION, { fit: 'inside', withoutEnlargement: true });
  }

  for (const quality of [90, 80, 65, 50]) {
    const buf = await img.jpeg({ quality, mozjpeg: true }).toBuffer();
    if (buf.length <= MAX_IMAGE_BYTES) return buf;
  }
  return img.jpeg({ quality: 40, mozjpeg: true }).toBuffer();
}

const MAX_RETRIES = 2;
const RETRY_DELAYS = [3000, 6000];

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function callArkAPI(base64Image, customPrompt) {
  const body = {
    model: ARK_MODEL_ID,
    prompt: customPrompt || CARTOON_PROMPT,
    image: `data:image/jpeg;base64,${base64Image}`,
    sequential_image_generation: 'disabled',
    response_format: 'url',
    size: '2K',
    stream: false,
    watermark: false,
  };
  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${ARK_API_KEY}`,
  };

  let lastErr;
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    try {
      if (attempt > 0) {
        const delay = RETRY_DELAYS[attempt - 1];
        console.log(`  ↻ 第 ${attempt} 次重试，等待 ${delay / 1000}s...`);
        await sleep(delay);
      }
      const resp = await axios.post(
        'https://ark.cn-beijing.volces.com/api/v3/images/generations',
        body,
        { headers, timeout: 120000 }
      );
      const url = resp.data?.data?.[0]?.url;
      if (!url) throw new Error('API 未返回图片 URL');
      return url;
    } catch (err) {
      lastErr = err;
      const detail = err.response?.data?.error?.message || err.message;
      const status = err.response?.status;
      // 4xx 客户端错误（非 429）不重试
      if (status && status >= 400 && status < 500 && status !== 429) {
        throw new Error(detail);
      }
      console.warn(`  ✕ 尝试 ${attempt + 1} 失败: ${detail}`);
    }
  }
  throw lastErr;
}

async function processOneImage(file, pubDir, sessionId, index, customPrompt) {
  const ext = path.extname(file.originalname).toLowerCase();
  let rawBuffer;

  if (ext === '.heic' || ext === '.heif') {
    const inputBuffer = await fs.readFile(file.path);
    rawBuffer = Buffer.from(
      await heicConvert({ buffer: inputBuffer, format: 'JPEG', quality: 0.95 })
    );
  } else {
    rawBuffer = await fs.readFile(file.path);
  }

  const jpegBuffer = await compressToLimit(rawBuffer);
  console.log(`[${sessionId}] 图片 ${index + 1} 压缩后 ${(jpegBuffer.length / 1024 / 1024).toFixed(1)}MB`);

  const base64Image = jpegBuffer.toString('base64');
  const cartoonUrl = await callArkAPI(base64Image, customPrompt);

  const cartoonResp = await axios.get(cartoonUrl, { responseType: 'arraybuffer', timeout: 60000 });
  const outName = `cartoon-${index}.jpg`;
  await fs.writeFile(path.join(pubDir, outName), cartoonResp.data);

  const baseName = path.basename(file.originalname, ext);
  return {
    index,
    imageUrl: `/files/${sessionId}/${outName}`,
    fileName: `${baseName}-卡通.jpg`,
  };
}

const CONCURRENCY = 3;

// 批量并发处理，流式返回结果 (NDJSON)
app.post('/api/process', upload.array('images', 9), async (req, res) => {
  if (!req.files?.length) {
    return res.status(400).json({ error: '请至少上传一张图片' });
  }
  if (req.files.length > 9) {
    return res.status(400).json({ error: '最多同时处理 9 张图片' });
  }
  if (!ARK_API_KEY) {
    return res.status(500).json({ error: '服务器未配置 ARK_API_KEY' });
  }

  const sessionId = crypto.randomUUID();
  const pubDir = path.join(PUBLIC_DIR, sessionId);
  await fs.mkdir(pubDir, { recursive: true });

  const total = req.files.length;
  console.log(`[${sessionId}] 开始并发处理 ${total} 张图片 (并发数 ${CONCURRENCY})`);

  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.flushHeaders();

  let aborted = false;
  req.on('close', () => { aborted = true; });

  // 并发池：最多同时跑 CONCURRENCY 个任务，谁先完成谁先返回
  let running = 0;
  let nextIdx = 0;
  await new Promise((resolveAll) => {
    let finished = 0;

    function tryLaunch() {
      while (running < CONCURRENCY && nextIdx < total && !aborted) {
        const i = nextIdx++;
        running++;
        console.log(`[${sessionId}] 处理 ${i + 1}/${total}: ${req.files[i].originalname}`);

        processOneImage(req.files[i], pubDir, sessionId, i)
          .then((result) => {
            if (!aborted) res.write(JSON.stringify({ ...result, total }) + '\n');
          })
          .catch((err) => {
            const detail = err.response?.data?.error?.message || err.message;
            console.error(`[${sessionId}] 图片 ${i + 1} 失败:`, detail);
            if (!aborted) {
              res.write(JSON.stringify({
                index: i, total,
                error: detail || '处理失败',
                fileName: req.files[i].originalname,
              }) + '\n');
            }
          })
          .finally(() => {
            running--;
            finished++;
            if (finished === total) resolveAll();
            else tryLaunch();
          });
      }
    }

    tryLaunch();
  });

  res.end();

  for (const file of req.files) await fs.unlink(file.path).catch(() => {});
  setTimeout(async () => {
    await fs.rm(pubDir, { recursive: true }).catch(() => {});
    console.log(`[${sessionId}] 已清理`);
  }, FILE_TTL_MS);
});

// 单张重试
app.post('/api/retry', upload.single('image'), async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: '请上传图片' });
  }
  if (!ARK_API_KEY) {
    return res.status(500).json({ error: '服务器未配置 ARK_API_KEY' });
  }

  const sessionId = crypto.randomUUID();
  const pubDir = path.join(PUBLIC_DIR, sessionId);
  await fs.mkdir(pubDir, { recursive: true });

  try {
    const customPrompt = req.body.prompt || null;
    const result = await processOneImage(req.file, pubDir, sessionId, 0, customPrompt);
    res.json(result);

    setTimeout(async () => {
      await fs.rm(pubDir, { recursive: true }).catch(() => {});
    }, FILE_TTL_MS);
  } catch (err) {
    const detail = err.response?.data?.error?.message || err.message;
    res.status(500).json({ error: detail || '处理失败' });
    await fs.rm(pubDir, { recursive: true }).catch(() => {});
  } finally {
    await fs.unlink(req.file.path).catch(() => {});
  }
});

async function start() {
  await fs.mkdir(UPLOADS_DIR, { recursive: true });
  await fs.mkdir(PUBLIC_DIR, { recursive: true });
  app.listen(PORT, () => {
    console.log(`\n🎨 图片卡通化服务已启动`);
    console.log(`   访问地址: http://localhost:${PORT}\n`);
  });
}

start().catch((err) => { console.error('启动失败:', err); process.exit(1); });
