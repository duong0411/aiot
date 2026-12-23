const express = require('express');
const router = express.Router();
const pushController = require('../controllers/push.controller');
const authMiddleware = require('../middleware/auth.middleware');

// Optional auth: nếu có Bearer thì gắn user; không có vẫn nhận (kèm chipId)
function optionalAuth(req, res, next) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return next();
  }
  return authMiddleware(req, res, next);
}

router.post('/register', optionalAuth, pushController.register);
router.post('/unregister', optionalAuth, pushController.unregister);

module.exports = router;
