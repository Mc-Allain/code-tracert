import { useEffect, useState } from 'react';
import { ProductList } from './components/ProductList';
import { getProducts, type Product } from './api';

export function App() {
  const [products, setProducts] = useState<Product[]>([]);

  useEffect(() => {
    getProducts().then(setProducts);
  }, []);

  return (
    <main>
      <h1>Shop</h1>
      <ProductList products={products} onRemoved={(id) => setProducts(products.filter((p) => p.id !== id))} />
    </main>
  );
}
