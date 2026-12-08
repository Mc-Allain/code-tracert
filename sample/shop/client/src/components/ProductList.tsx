import { addToCart, removeFromCart, type Product } from '../api';

type Props = { products: Product[]; onRemoved: (id: number) => void };

export function ProductList({ products, onRemoved }: Props) {
  async function handleRemove(id: number) {
    await removeFromCart(id);
    onRemoved(id);
  }

  return (
    <ul>
      {products.map((p) => (
        <li key={p.id}>
          {p.name}
          <button onClick={() => addToCart(p.id)}>Add to cart</button>
          <button onClick={() => handleRemove(p.id)}>Remove</button>
        </li>
      ))}
    </ul>
  );
}
