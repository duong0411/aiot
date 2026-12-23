const mongoose = require('mongoose');

/** Ngưỡng cosine dùng chung — sửa trong MongoDB, không gửi từ điện thoại. */
const faceSettingSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true, default: 'default' },
    cosineThreshold: { type: Number, required: true, default: 0.502, min: 0, max: 1 },
  },
  { timestamps: true }
);

module.exports = mongoose.model('FaceSetting', faceSettingSchema);
