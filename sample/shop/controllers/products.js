const productService = require('../services/productService');

exports.list = async (req, res) => {
  const items = await productService.findAll();
  res.json(items.map(formatProduct));
};

exports.getById = async (req, res) => {
  const item = await productService.findById(req.params.id);
  if (!item) return res.status(404).json({ error: 'Not found' });
  res.json(formatProduct(item));
};

exports.create = async (req, res) => {
  const item = await productService.create(req.body);
  res.status(201).json(formatProduct(item));
};

function formatProduct(p) {
  return { ...p, price: `$${(p.priceCents / 100).toFixed(2)}` };
}
