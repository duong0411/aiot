const express = require('express');
const router = express.Router();
const faceController = require('../controllers/face.controller');
const authMiddleware = require('../middleware/auth.middleware');

router.use(authMiddleware);

router.get('/', faceController.list);
router.post('/register', faceController.register);
router.post('/sample', faceController.addSample);
router.post('/identify', faceController.identify);
router.delete('/:personId', faceController.remove);

module.exports = router;
