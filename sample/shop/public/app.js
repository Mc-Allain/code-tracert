async function loadProducts() {
  const res = await fetch('/api/products');
  renderProducts(await res.json());
}

function renderProducts(items) {
  const list = document.getElementById('list');
  list.innerHTML = '';
  for (const p of items) {
    const li = document.createElement('li');
    li.textContent = `${p.name} — ${p.price}`;
    li.addEventListener('click', () => addToCart(p.id));
    list.appendChild(li);
  }
}

async function addToCart(productId) {
  await fetch('/api/cart/items', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ productId }),
  });
  showMessage('Added to cart');
}

function showMessage(text) {
  console.log(text);
}

async function loadReport(kind) {
  // Built at runtime, so it can't be matched to a route.
  const res = await fetch(buildReportUrl(kind));
  return res.json();
}

function buildReportUrl(kind) {
  return '/api/reports/' + kind;
}

document.addEventListener('DOMContentLoaded', loadProducts);
