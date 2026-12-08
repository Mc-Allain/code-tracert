const express = require('express');
const products = require('../controllers/products');
const { requireAdmin } = require('../middleware/auth');

const router = express.Router();

router.get('/', products.list);
router.get('/:id', products.getById);
router.post('/', requireAdmin, products.create);

module.exports = router;
