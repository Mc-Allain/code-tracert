const express = require('express');
const cartService = require('../services/cartService');

const router = express.Router();

router.post('/items', async (req, res) => {
  const cart = await cartService.addItem(req.body.productId, req.body.quantity);
  res.status(201).json(cart);
});

router.delete('/items/:id', async (req, res) => {
  res.json(await cartService.removeItem(req.params.id));
});

module.exports = router;
