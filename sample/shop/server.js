const express = require('express');
const { requestLogger } = require('./middleware/logger');
const productsRouter = require('./routes/products');

const app = express();

app.use(express.json());
app.use(requestLogger);
app.use(express.static('public'));

app.use('/api/products', productsRouter);
app.use('/api/cart', require('./routes/cart'));

app.listen(3000, () => console.log('Shop running on http://localhost:3000'));
