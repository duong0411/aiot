const mongoose = require('mongoose');
const { EMBEDDING_DIM } = require('../config/face');

/**
 * Gallery khuôn mặt 1:N — lưu embedding trên MongoDB Docker (public qua API HTTPS).
 * embedding: vector 256 float (SFace IR50 e256), L2-normalized phía client.
 */
const faceSchema = new mongoose.Schema(
  {
    ownerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    personId: {
      type: String,
      required: true,
      index: true,
    },
    name: {
      type: String,
      required: true,
      trim: true,
    },
    /** Model tạo ra embeddings; bản ghi thiếu trường này là của model cũ. */
    embeddingModel: { type: String },
    /** Nhiều mẫu / người — match lấy max cosine */
    embeddings: {
      type: [[Number]],
      default: [],
      validate: {
        validator(arr) {
          return Array.isArray(arr) && arr.every(
            (e) => Array.isArray(e) && e.length === EMBEDDING_DIM
          );
        },
        message: `Mỗi embedding phải là mảng ${EMBEDDING_DIM} số`,
      },
    },
  },
  { timestamps: true }
);

faceSchema.index({ ownerId: 1, personId: 1 }, { unique: true });

module.exports = mongoose.model('Face', faceSchema);
