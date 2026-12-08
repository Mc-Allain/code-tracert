export type Product = { id: number; name: string; price: string };

export async function getProducts(): Promise<Product[]> {
  const res = await fetch('/api/products');
  return res.json();
}

export async function addToCart(productId: number) {
  await fetch('/api/cart/items', { method: 'POST', body: JSON.stringify({ productId }) });
}

export async function removeFromCart(id: number) {
  await fetch(`/api/cart/items/${id}`, { method: 'DELETE' });
}
