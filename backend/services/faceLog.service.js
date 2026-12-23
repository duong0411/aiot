const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { EMBEDDING_DIM } = require('../config/face');

const LOG_ROOT = process.env.FACE_LOG_DIR || path.join(__dirname, '..', 'face_logs');
const MIN_GAP_MS = 2000;
const lastSavedAt = { pass: 0, fail: 0 };

function ensureDirs() {
  for (const kind of ['pass', 'fail']) {
    fs.mkdirSync(path.join(LOG_ROOT, kind), { recursive: true });
  }
}

function safeName(value) {
  return String(value || 'unknown')
    .replace(/[^\p{L}\p{N}_-]+/gu, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40) || 'unknown';
}

function stamp(date) {
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return (
    `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}` +
    `-${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}` +
    `-${p(date.getMilliseconds(), 3)}`
  );
}

function decodeImage(image) {
  if (typeof image !== 'string' || image.length < 32) return null;
  const raw = image.includes(',') ? image.slice(image.indexOf(',') + 1) : image;
  let buf;
  try {
    buf = Buffer.from(raw, 'base64');
  } catch (_) {
    return null;
  }
  if (!buf || buf.length < 32 || buf.length > 4 * 1024 * 1024) return null;
  const isPng = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  const isJpg = buf[0] === 0xff && buf[1] === 0xd8;
  if (!isPng && !isJpg) return null;
  return { buf, ext: isPng ? 'png' : 'jpg' };
}

function validEmbedding(embedding) {
  if (!Array.isArray(embedding) || embedding.length !== EMBEDDING_DIM) return null;
  const out = new Array(EMBEDDING_DIM);
  for (let i = 0; i < EMBEDDING_DIM; i++) {
    const n = Number(embedding[i]);
    if (!Number.isFinite(n)) return null;
    out[i] = n;
  }
  return out;
}

/**
 * Lưu ảnh nhận diện ra máy host.
 * pass = cosine đạt ngưỡng, fail = có mặt nhưng chưa khớp.
 * Mỗi log cần tên người khớp và embedding đúng EMBEDDING_DIM chiều.
 */
function saveIdentifyImage({ image, accepted, top1, threshold, embedding }) {
  const decoded = decodeImage(image);
  const vector = validEmbedding(embedding);
  if (!decoded || !vector) return null;

  const kind = accepted ? 'pass' : 'fail';
  const now = Date.now();
  if (now - lastSavedAt[kind] < MIN_GAP_MS) return null;
  lastSavedAt[kind] = now;

  ensureDirs();
  const when = new Date(now);
  const score = top1 && Number.isFinite(top1.score) ? top1.score : -1;
  const matched = accepted || top1 || {};
  const name = matched.name || null;
  const personId = matched.personId || null;
  const faceId = matched.id ? String(matched.id) : null;
  const logId = `log_${stamp(when)}_${crypto.randomBytes(3).toString('hex')}`;
  const file = `${logId}_${kind}_${safeName(personId || name)}_score${score.toFixed(3)}.${decoded.ext}`;
  const imagePath = path.join(LOG_ROOT, kind, file);
  const record = {
    id: logId,
    time: when.toISOString(),
    result: kind,
    personId,
    faceId,
    name,
    score,
    threshold,
    embeddingDim: EMBEDDING_DIM,
    embedding: vector,
    image: file,
    imagePath: path.join(kind, file),
  };
  fs.writeFileSync(imagePath, decoded.buf);
  fs.writeFileSync(
    imagePath.replace(/\.(png|jpg)$/i, '.json'),
    JSON.stringify(record, null, 2)
  );
  fs.appendFileSync(path.join(LOG_ROOT, 'index.jsonl'), `${JSON.stringify(record)}\n`);
  return record;
}

module.exports = { saveIdentifyImage, LOG_ROOT };
