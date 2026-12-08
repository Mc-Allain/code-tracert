const db = require('./db');

class ProductService {
  findAll() {
    return db.query('SELECT * FROM products');
  }

  findById(id) {
    return db.queryOne('SELECT * FROM products WHERE id = ?', [id]);
  }

  async create(data) {
    this.validate(data);
    return db.insert('products', data);
  }

  validate(data) {
    if (!data.name) throw new Error('Name is required');
  }
}

module.exports = new ProductService();
