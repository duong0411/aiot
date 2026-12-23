const User = require('../models/user.model');

// POST /api/push/register — Face AIoT đăng ký FCM FID + chipId
exports.register = async (req, res) => {
  try {
    const token = String(req.body?.token || '').trim();
    const chipId = String(req.body?.chipId || '').trim();
    const platform = String(req.body?.platform || 'android').trim();

    if (!token) {
      return res.status(400).json({ success: false, message: 'token required' });
    }

    // Có JWT → gắn vào user; không có vẫn lưu theo chipId (anonymous device)
    if (req.userId) {
      const user = await User.findById(req.userId);
      if (!user) {
        return res.status(404).json({ success: false, message: 'User not found' });
      }
      user.fcmTokens = (user.fcmTokens || []).filter((t) => t.token !== token);
      user.fcmTokens.push({ token, platform, updatedAt: new Date() });
      if (chipId) user.chipId = chipId;
      await user.save({ validateBeforeSave: false });
      console.log(`[push] register user=${user._id} chip=${user.chipId} platform=${platform}`);
      return res.json({ success: true });
    }

    if (!chipId) {
      return res.status(400).json({
        success: false,
        message: 'chipId required when not authenticated',
      });
    }

    // Gắn token vào mọi user cùng chipId; nếu chưa có user thì tạo doc ẩn không được — chỉ updateMany
    const result = await User.updateMany(
      { chipId },
      {
        $pull: { fcmTokens: { token } },
      },
    );
    await User.updateMany(
      { chipId },
      {
        $push: { fcmTokens: { token, platform, updatedAt: new Date() } },
      },
    );

    if (result.matchedCount === 0) {
      // Chưa có user với chip này — lưu token vào user đầu tiên có chip trống? bỏ qua, log
      console.warn(`[push] no user with chipId=${chipId}; token chưa gắn user`);
      return res.status(404).json({
        success: false,
        message: 'Không tìm thấy user với chipId này. Đăng nhập rồi thử lại.',
      });
    }

    console.log(`[push] register chip=${chipId} platform=${platform}`);
    return res.json({ success: true });
  } catch (err) {
    console.error('[push] register', err);
    return res.status(500).json({ success: false, message: 'Lỗi server' });
  }
};

// POST /api/push/unregister
exports.unregister = async (req, res) => {
  try {
    const token = String(req.body?.token || '').trim();
    if (!token) {
      return res.status(400).json({ success: false, message: 'token required' });
    }
    const filter = req.userId ? { _id: req.userId } : {};
    await User.updateMany(filter, { $pull: { fcmTokens: { token } } });
    return res.json({ success: true });
  } catch (err) {
    console.error('[push] unregister', err);
    return res.status(500).json({ success: false, message: 'Lỗi server' });
  }
};
