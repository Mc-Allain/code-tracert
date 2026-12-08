const db = require('./db');
const productService = require('./productService');

async function addItem(productId, quantity = 1) {
  const product = await productService.findById(productId);
  if (!product) throw new Error('Unknown product');
  await db.insert('cart_items', { productId, quantity });
  return getCart();
}

async function removeItem(id) {
  await db.remove('cart_items', id);
  return getCart();
}

function getCart() {
  return db.query('SELECT * FROM cart_items');
}

module.exports = { addItem, removeItem, getCart };
