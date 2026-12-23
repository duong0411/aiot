const Face = require('../models/face.model');
const FaceSetting = require('../models/faceSetting.model');
const crypto = require('crypto');
const { EMBEDDING_DIM, EMBEDDING_MODEL } = require('../config/face');
const { saveIdentifyImage } = require('../services/faceLog.service');

const DEFAULT_THRESHOLD = 0.502;

/** Đọc ngưỡng cosine từ MongoDB. Ghi DEFAULT_THRESHOLD để bản ghi cũ không giữ ngưỡng trước đó. */
async function loadThreshold() {
  const doc = await FaceSetting.findOneAndUpdate(
    { key: 'default' },
    {
      $set: { cosineThreshold: DEFAULT_THRESHOLD },
      $setOnInsert: { key: 'default' },
    },
    { upsert: true, new: true }
  ).lean();
  const n = Number(doc && doc.cosineThreshold);
  if (!Number.isFinite(n) || n <= 0 || n > 1) return DEFAULT_THRESHOLD;
  return n;
}

function l2(vec) {
  let s = 0;
  for (let i = 0; i < vec.length; i++) s += vec[i] * vec[i];
  s = Math.sqrt(s) || 1e-9;
  return vec.map((x) => x / s);
}

function cosine(a, b) {
  if (!a || !b || a.length !== b.length) return -1;
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return dot; // cả 2 đã L2
}

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Embedding đúng số chiều của model hiện tại. */
function isEmbedding(e) {
  return Array.isArray(e) && e.length === EMBEDDING_DIM && e.every((x) => Number.isFinite(Number(x)));
}

/** App cũ không gửi model hoặc gửi model khác: chặn để không trộn vector. */
function rejectOldModel(req, res) {
  if (req.body.model === EMBEDDING_MODEL) return false;
  res.status(400).json({
    success: false,
    message: 'Ứng dụng đang dùng model nhận diện cũ, hãy cập nhật bản mới',
  });
  return true;
}

/** Bỏ mẫu của model cũ, không so khớp được với model hiện tại. */
function currentEmbeddings(face) {
  if (face.embeddingModel !== EMBEDDING_MODEL) return [];
  return (face.embeddings || []).filter((e) => Array.isArray(e) && e.length === EMBEDDING_DIM);
}

function scorePerson(probe, embeddings) {
  let best = -1;
  for (const e of embeddings) {
    if (!Array.isArray(e) || e.length !== probe.length) continue;
    const s = cosine(probe, e);
    if (s > best) best = s;
  }
  return best;
}

/** GET /api/faces — mọi khuôn mặt trên server, mọi tài khoản. */
exports.list = async (req, res) => {
  try {
    const [faces, threshold] = await Promise.all([
      Face.find({})
        .select('personId name embeddings embeddingModel createdAt updatedAt ownerId')
        .populate('ownerId', 'name chipId')
        .sort({ createdAt: -1 })
        .lean(),
      loadThreshold(),
    ]);
    res.json({
      success: true,
      threshold,
      data: faces.map((f) => {
        const owner = f.ownerId && typeof f.ownerId === 'object' ? f.ownerId : null;
        const ownerId = owner ? owner._id : f.ownerId;
        return {
          id: f._id,
          personId: f.personId,
          name: f.name,
          sampleCount: currentEmbeddings(f).length,
          createdAt: f.createdAt,
          ownerName: owner ? owner.name : '',
          ownerChip: owner ? owner.chipId || '' : '',
          mine: String(ownerId) === String(req.userId),
        };
      }),
      count: faces.length,
    });
  } catch (err) {
    console.error('face.list', err);
    res.status(500).json({ success: false, message: 'Lỗi server' });
  }
};

/** POST /api/faces/register  { name, embedding[], personId? } */
exports.register = async (req, res) => {
  try {
    const { name, embedding, personId } = req.body;
    if (!String(name || '').trim() || !isEmbedding(embedding)) {
      return res.status(400).json({
        success: false,
        message: `Cần name + embedding (mảng float ${EMBEDDING_DIM} chiều)`,
      });
    }
    if (rejectOldModel(req, res)) return;
    const emb = l2(embedding.map(Number));
    const trimmed = String(name).trim();
    const sameName = await Face.findOne({
      name: { $regex: `^${escapeRegex(trimmed)}$`, $options: 'i' },
    }).lean();
    // Bản ghi của chính chủ chỉ còn mẫu model cũ: cho đăng ký lại, ghi đè bằng mẫu mới.
    const stale =
      sameName &&
      String(sameName.ownerId) === String(req.userId) &&
      currentEmbeddings(sameName).length === 0;
    if (sameName && !stale) {
      return res.status(409).json({
        success: false,
        message: `Tên "${sameName.name}" đã có trong hệ thống, không thể đăng ký`,
      });
    }

    const thr = await loadThreshold();
    const faces = await Face.find({}).lean();
    let matched = null;
    for (const item of faces) {
      const score = scorePerson(emb, currentEmbeddings(item));
      if (score >= thr && (!matched || score > matched.score)) {
        matched = { name: item.name, score };
      }
    }
    if (matched) {
      return res.status(409).json({
        success: false,
        message: `Khuôn mặt đã đăng ký với tên "${matched.name}", không thể đăng ký`,
      });
    }

    if (stale) {
      const face = await Face.findOneAndUpdate(
        { _id: sameName._id },
        { $set: { embeddings: [emb], embeddingModel: EMBEDDING_MODEL } },
        { new: true }
      );
      if (face) {
        return res.status(200).json({
          success: true,
          message: 'Đã đăng ký lại khuôn mặt theo model mới',
          data: {
            id: face._id,
            personId: face.personId,
            name: face.name,
            sampleCount: face.embeddings.length,
          },
        });
      }
    }

    const face = await Face.create({
      ownerId: req.userId,
      personId: personId || `face_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      name: trimmed,
      embeddings: [emb],
      embeddingModel: EMBEDDING_MODEL,
    });

    res.status(201).json({
      success: true,
      message: 'Đã lưu mặt lên MongoDB (1:N gallery)',
      data: {
        id: face._id,
        personId: face.personId,
        name: face.name,
        sampleCount: face.embeddings.length,
      },
    });
  } catch (err) {
    console.error('face.register', err);
    res.status(500).json({ success: false, message: 'Lỗi server' });
  }
};

/** POST /api/faces/sample  { personId, embedding[] } — thêm mẫu */
exports.addSample = async (req, res) => {
  try {
    const { personId, embedding } = req.body;
    if (!personId || !isEmbedding(embedding)) {
      return res.status(400).json({ success: false, message: `Cần personId + embedding ${EMBEDDING_DIM} chiều` });
    }
    if (rejectOldModel(req, res)) return;
    const face = await Face.findOne({ ownerId: req.userId, personId });
    if (!face) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy người' });
    }
    face.embeddings = [...currentEmbeddings(face), l2(embedding.map(Number))].slice(-5);
    face.embeddingModel = EMBEDDING_MODEL;
    await face.save();
    res.json({
      success: true,
      data: { personId: face.personId, sampleCount: face.embeddings.length },
    });
  } catch (err) {
    console.error('face.addSample', err);
    res.status(500).json({ success: false, message: 'Lỗi server' });
  }
};

/**
 * POST /api/faces/identify  { embedding[], image? }
 * Mobile gửi embedding. Server cosine, lấy đúng top 1, so với ngưỡng trong DB.
 * image (base64 PNG/JPEG) được lưu vào face_logs/pass hoặc face_logs/fail.
 */
exports.identify = async (req, res) => {
  try {
    const { embedding, image } = req.body;
    if (!isEmbedding(embedding)) {
      return res.status(400).json({
        success: false,
        message: `Cần embedding (mảng float ${EMBEDDING_DIM} chiều)`,
      });
    }
    if (rejectOldModel(req, res)) return;
    const probe = l2(embedding.map(Number));
    const thr = await loadThreshold();
    const faces = await Face.find({}).populate('ownerId', 'name').lean();

    const ranked = faces
      .map((f) => ({
        id: f._id,
        personId: f.personId,
        name: f.name,
        ownerName: f.ownerId && f.ownerId.name ? f.ownerId.name : '',
        score: scorePerson(probe, currentEmbeddings(f)),
        sampleCount: currentEmbeddings(f).length,
      }))
      .sort((a, b) => b.score - a.score);

    const top1 = ranked.length
      ? { ...ranked[0], rank: 1 }
      : null;
    const accepted = top1 && top1.score >= thr ? top1 : null;

    let log = null;
    try {
      log = saveIdentifyImage({
        image,
        accepted,
        top1,
        threshold: thr,
        embedding,
      });
    } catch (logErr) {
      console.error('face.identify log', logErr.message);
    }

    res.json({
      success: true,
      data: {
        accepted,
        top1,
        hits: top1 ? [top1] : [],
        threshold: thr,
        gallerySize: faces.length,
        logId: log && log.id ? log.id : null,
        host: 'mongodb://alot-mongodb/alot_db (Docker) via public API',
      },
    });
  } catch (err) {
    console.error('face.identify', err);
    res.status(500).json({ success: false, message: 'Lỗi server' });
  }
};

/** DELETE /api/faces/:personId */
exports.remove = async (req, res) => {
  try {
    const r = await Face.deleteOne({
      ownerId: req.userId,
      personId: req.params.personId,
    });
    if (!r.deletedCount) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy' });
    }
    res.json({ success: true, message: 'Đã xoá khỏi MongoDB' });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Lỗi server' });
  }
};
