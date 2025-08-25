const API_BASE = window.__API_BASE || '';
const els = {
  resultsGrid: document.getElementById('resultsGrid'),
  noResults: document.getElementById('noResults'),
  addListingBtn: document.getElementById('addListingBtn'),
  searchInput: document.getElementById('searchInput'),
  mainSearchBtn: document.getElementById('mainSearchBtn'),
  filterSelect: document.getElementById('filterSelect'),
  viewListingModal: document.getElementById('viewListingModal'),
  viewListingContent: document.getElementById('viewListingContent'),
  listingDetailsModal: document.getElementById('listingDetailsModal'),
  manualAddModal: document.getElementById('manualAddModal'),
  searchBookModal: document.getElementById('searchBookModal'),
  adminModal: document.getElementById('adminModal'),
  listingBookCover: document.getElementById('listingBookCover'),
  listingBookTitle: document.getElementById('listingBookTitle'),
  listingBookAuthor: document.getElementById('listingBookAuthor'),
  listingForm: document.getElementById('listingForm'),
  listingType: document.getElementById('listingType'),
  listingPrice: document.getElementById('listingPrice'),
  listingQuantity: document.getElementById('listingQuantity'),
  listingCondition: document.getElementById('listingCondition'),
  sellerName: document.getElementById('sellerName'),
  sellerPhone: document.getElementById('sellerPhone'),
  sellerEmail: document.getElementById('sellerEmail'),
  apiSearchInput: document.getElementById('apiSearchInput'),
  apiSearchBtn: document.getElementById('apiSearchBtn'),
  apiSearchResults: document.getElementById('apiSearchResults'),
  apiLoader: document.getElementById('apiLoader'),
};
let allListings = [];
let booksCache = {};
let combinedData = [];
let currentBook = null;

function placeholderCover(w=400,h=600){ return `https://placehold.co/${w}x${h}/e2e8f0/a0aec0?text=Imazhi+Mungon`; }

function openModal(el){ el.classList.remove('hidden'); setTimeout(()=>{ el.classList.remove('opacity-0'); el.querySelector('.modal-content').classList.remove('scale-95'); },10); }
function closeModal(el){ el.classList.add('opacity-0'); el.querySelector('.modal-content').classList.add('scale-95'); setTimeout(()=> el.classList.add('hidden'), 300); }
document.body.addEventListener('click', (e)=>{
  const btn = e.target.closest('[data-close]'); if(!btn) return;
  const id = btn.getAttribute('data-close'); closeModal(document.getElementById(id));
});

// SSE ticker
(function sseTicker(){
  const src = new EventSource(`${API_BASE}/api/notifications/stream`);
  const ticker = document.getElementById('breakingNewsTicker');
  function append(message){
    const div = document.createElement('div');
    div.className = 'ticker-item font-semibold px-8';
    div.innerHTML = `<i class="fas fa-bullhorn text-yellow-300 mr-2"></i> ${message}`;
    ticker.appendChild(div);
    // keep only last 20
    while(ticker.children.length > 20) ticker.removeChild(ticker.firstChild);
  }
  src.addEventListener('tick', ev=>{
    const { message } = JSON.parse(ev.data||'{}');
    if(message) append(message);
  });
})();

// Search
async function handleMainSearch(){
  const query = els.searchInput.value.trim();
  const filter = els.filterSelect.value;
  const grid = els.resultsGrid; const noRes = els.noResults;
  if(!query){
    renderLocalListings([]); noRes.classList.add('hidden'); grid.classList.remove('hidden'); return;
  }
  grid.innerHTML = `<div class="col-span-full text-center p-8"><div class="loader ease-linear rounded-full border-4 border-t-4 border-gray-200 h-12 w-12 mx-auto"></div><p class="mt-2 text-gray-500">Duke kërkuar...</p></div>`;
  noRes.classList.add('hidden'); grid.classList.remove('hidden');
  const [ol, gb, local] = await Promise.all([
    fetch(`${API_BASE}/api/ext/openlibrary?query=${encodeURIComponent(query)}&limit=20`).then(r=>r.json()).catch(()=>[]),
    fetch(`${API_BASE}/api/ext/google-books?query=${encodeURIComponent(query)}&max=20`).then(r=>r.json()).catch(()=>[]),
    fetch(`${API_BASE}/api/books?search=${encodeURIComponent(query)}&withInventory=1`).then(r=>r.json()).catch(()=>[])
  ]);
  // Dedup by title+author
  const map = new Map();
  function add(x){
    const key = (x.title||'') + '|' + (x.author||'');
    if(!map.has(key)) map.set(key, x);
  }
  [...ol, ...gb, ...local].forEach(add);
  const list = Array.from(map.values());
  renderResults(list);
}
els.mainSearchBtn.addEventListener('click', handleMainSearch);
els.searchInput.addEventListener('keypress', e=>{ if(e.key==='Enter') handleMainSearch(); });
els.filterSelect.addEventListener('change', ()=> applyLocalFilters());

function renderResults(books){
  const grid = els.resultsGrid;
  grid.innerHTML = '';
  if(!books.length){ els.noResults.classList.remove('hidden'); grid.classList.add('hidden'); return; }
  els.noResults.classList.add('hidden'); grid.classList.remove('hidden');

  books.forEach(b=>{
    const card = document.createElement('div');
    card.className = 'bg-white rounded-xl shadow-md overflow-hidden transform hover:-translate-y-1 transition duration-300 book-card relative';
    const cover = b.cover_url || window.PLACEHOLDER;
    card.innerHTML = `
      <img class="h-64 w-full object-cover" src="${cover}" onerror="this.onerror=null;this.src='${window.PLACEHOLDER}';">
      <div class="p-4">
        <h3 class="font-bold text-lg truncate">${b.title}</h3>
        <p class="text-gray-500 text-sm truncate">${b.author||''}</p>
      </div>
      <div class="absolute inset-0 bg-black bg-opacity-70 flex items-center justify-center opacity-0 overlay cursor-pointer">
        <button class="text-white font-bold py-2 px-4 rounded border-2 border-white hover:bg-white hover:text-black transition">Shiko / Listo</button>
      </div>
    `;
    card.querySelector('.overlay').addEventListener('click', ()=> showBookAndListingDetails(b));
    grid.appendChild(card);
  });
}

function applyLocalFilters(){ /* local only in future; kept for UI parity */ }

async function ensureLocalBookId(book){
  // Try to find existing by title+author
  const existing = await fetch(`${API_BASE}/api/books?search=${encodeURIComponent(book.title)}`).then(r=>r.json()).catch(()=>[]);
  let found = existing.find(x=> (x.title||'')===book.title && (x.author||'')===(book.author||''));
  if(found) return found.id;
  // Create
  const resp = await fetch(`${API_BASE}/api/books`, {
    method:'POST', headers:{'Content-Type':'application/json'},
    body: JSON.stringify({
      external_source: book.source || null,
      external_id: book.external_id || null,
      title: book.title, author: book.author || null,
      cover_url: book.cover_url || null, isbn: book.isbn || null
    })
  });
  const data = await resp.json();
  return data.id;
}

async function fetchBookDescriptionOpenLibrary(book){
  if(book.source==='openlibrary' && book.external_id){
    const key = book.external_id.replace('/works/','');
    try{
      const r = await fetch(`https://openlibrary.org/works/${key}.json`);
      const d = await r.json();
      let description = 'Përshkrimi nuk është i disponueshëm.';
      if (typeof d.description === 'string') description = d.description;
      else if (d.description && typeof d.description==='object' && d.description.value) description = d.description.value;
      return description;
    }catch{return null;}
  }
  return null;
}

async function showBookAndListingDetails(book){
  const cover = book.cover_url || placeholderCover(200,300);
  openModal(els.viewListingModal);
  els.viewListingContent.innerHTML = `<div class="text-center p-8"><div class="loader ease-linear rounded-full border-4 border-t-4 border-gray-200 h-12 w-12 mx-auto"></div></div>`;
  let localBookId = book.id || null;
  if(!localBookId){ try{ localBookId = await ensureLocalBookId(book); }catch{} }
  let description = await fetchBookDescriptionOpenLibrary(book);
  if(!description) description = 'Përshkrimi nuk është i disponueshëm.';

  let [localListings, comments, aggregate] = [[],[],{ total_quantity:0, min_price:null }];
  if(localBookId){
    try {
      [localListings, comments, aggregate] = await Promise.all([
        fetch(`${API_BASE}/api/listings?book_id=${localBookId}`).then(r=>r.json()).catch(()=>[]),
        fetch(`${API_BASE}/api/comments?book_id=${localBookId}`).then(r=>r.json()).catch(()=>[]),
        fetch(`${API_BASE}/api/inventory/aggregate?book_id=${localBookId}`).then(r=>r.json()).catch(()=>({ total_quantity:0, min_price:null })),
      ]);
    } catch {}
  }

  function renderComments(list){
    if(!list || !list.length) return '<p class="text-gray-500">Bëhu i pari që komenton.</p>';
    return list.map(c => `
      <div class="border p-3 rounded-lg bg-white">
        <div class="flex items-center justify-between">
          <p class="font-semibold">${c.user_name}</p>
          <div class="text-xs text-gray-400">${c.created_at}</div>
        </div>
        <p class="text-gray-700 mt-1 whitespace-pre-line">${c.body}</p>
        <div class="mt-2 text-sm"><button class="text-red-600 hover:underline" data-flag-id="${c.id}">Raporto</button></div>
      </div>
    `).join('');
  }
  const aggInfo = `<div class="mt-2 text-sm text-gray-600">Inventar aktiv: <span class="font-semibold">${aggregate.total_quantity||0} copë</span>${aggregate.min_price? ` • nga <span class="font-semibold">${aggregate.min_price} Lekë</span>`:''}</div>`;

  els.viewListingContent.innerHTML = `
    <div class="grid grid-cols-1 md:grid-cols-3 gap-6">
      <div class="md:col-span-1">
        <img src="${cover}" class="w-full h-auto object-cover rounded-lg shadow-lg" onerror="this.onerror=null;this.src='${placeholderCover(200,300)}';">
        ${aggInfo}
      </div>
      <div class="md:col-span-2">
        <h3 class="text-3xl font-bold">${book.title}</h3>
        <p class="text-lg text-gray-500 mb-4">${book.author||''}</p>
        <div class="mt-4 border-t pt-4">
          <h4 class="font-semibold text-xl mb-2">Përshkrimi i Librit</h4>
          <p class="text-gray-700 max-h-48 overflow-y-auto pr-2">${description}</p>
        </div>
      </div>
    </div>
    <div class="mt-6 border-t pt-4">
      <h4 class="font-semibold text-xl mb-3">Njoftime për këtë libër</h4>
      ${ (localListings && localListings.length) ?
        `<div class="space-y-4">` + localListings.map(l => {
          const po = (l.type==='buy') ? `Kërkohet nga ${l.contact_name||'Anonim'}` : `${l.contact_name||'Anonim'} - <span class="text-blue-600 font-bold">${(l.price??'-')} Lekë</span>`;
          const qty = l.quantity ? ` • ${l.quantity} copë` : '';
          return `<div class="border p-3 rounded-lg bg-gray-50">
            <p class="font-semibold">${po}${qty}</p>
            <div class="text-sm mt-2">
              ${l.contact_phone? `<a href="tel:${l.contact_phone}" class="text-blue-600 hover:underline mr-4"><i class="fas fa-phone mr-1"></i> ${l.contact_phone}</a>`:''}
              ${l.contact_email? `<a href="mailto:${l.contact_email}" class="text-blue-600 hover:underline"><i class="fas fa-envelope mr-1"></i> ${l.contact_email}</a>`:''}
            </div></div>`;
        }).join('') + `</div>` :
        `<p class="text-gray-500">Ende nuk ka asnjë njoftim për këtë libër. Bëhu i pari!</p>`
      }
    </div>
    <div class="mt-6 border-t pt-4">
      <h4 class="font-semibold text-xl mb-3">Komente</h4>
      <div id="commentsList" class="space-y-3">${renderComments(comments)}</div>
      <div class="mt-4 bg-gray-50 border rounded-lg p-3">
        <div class="grid grid-cols-1 md:grid-cols-3 gap-3">
          <input id="commentName" placeholder="Emri" class="p-2 border rounded">
          <textarea id="commentBody" rows="2" placeholder="Shkruaj koment..." class="p-2 border rounded md:col-span-2"></textarea>
        </div>
        <div class="text-right mt-2">
          <button id="commentSubmit" class="bg-blue-600 text-white px-4 py-2 rounded hover:bg-blue-700">Dërgo Koment</button>
        </div>
      </div>
    </div>
    <div class="mt-6 border-t pt-4 text-center">
      <button id="listThisBookBtn" class="bg-blue-600 text-white px-6 py-3 rounded-lg font-semibold hover:bg-blue-700 transition duration-300 shadow-sm">
        <i class="fas fa-plus-circle mr-2"></i>Shto Njoftimin Tënd për këtë Libër
      </button>
    </div>
  `;

  document.getElementById('commentSubmit').addEventListener('click', async ()=>{
    const name = document.getElementById('commentName').value.trim();
    const body = document.getElementById('commentBody').value.trim();
    if(!name || !body) return;
    await fetch(`${API_BASE}/api/comments`, {
      method:'POST', headers:{'Content-Type':'application/json'},
      body: JSON.stringify({ book_id: localBookId, user_name: name, body })
    });
    const list = await fetch(`${API_BASE}/api/comments?book_id=${localBookId}`).then(r=>r.json());
    document.getElementById('commentsList').innerHTML = renderComments(list);
    document.getElementById('commentBody').value='';
  });

  document.getElementById('commentsList').addEventListener('click', async (e)=>{
    const btn = e.target.closest('[data-flag-id]'); if(!btn) return;
    const id = btn.getAttribute('data-flag-id');
    await fetch(`${API_BASE}/api/comments/${id}/flag`, { method:'POST' });
    btn.textContent = 'U raportua'; btn.disabled = true;
  });

  document.getElementById('listThisBookBtn').addEventListener('click', ()=>{
    currentBook = book;
    els.listingBookCover.src = cover;
    els.listingBookTitle.textContent = book.title;
    els.listingBookAuthor.textContent = book.author || '';
    closeModal(els.viewListingModal);
    openModal(els.listingDetailsModal);
  });
}

els.addListingBtn.addEventListener('click', ()=> openModal(els.searchBookModal));
document.getElementById('openManualAddBtn').addEventListener('click', ()=>{ closeModal(els.searchBookModal); openModal(els.manualAddModal); });

els.apiSearchBtn.addEventListener('click', doApiSearch);
els.apiSearchInput.addEventListener('keypress', e=>{ if(e.key==='Enter') doApiSearch(); });
async function doApiSearch(){
  const q = els.apiSearchInput.value.trim(); if(!q) return;
  els.apiLoader.classList.remove('hidden'); els.apiSearchResults.innerHTML='';
  try{
    const [ol, gb] = await Promise.all([
      fetch(`${API_BASE}/api/ext/openlibrary?query=${encodeURIComponent(q)}&limit=10`).then(r=>r.json()).catch(()=>[]),
      fetch(`${API_BASE}/api/ext/google-books?query=${encodeURIComponent(q)}&max=10`).then(r=>r.json()).catch(()=>[]),
    ]);
    const items = [...ol, ...gb];
    if(!items.length){ els.apiSearchResults.innerHTML = `<p class="text-center text-gray-500">S'u gjet asgjë. Shtoni manualisht.</p>`; }
    for(const book of items){
      const div = document.createElement('div');
      const cover = book.cover_url || 'https://placehold.co/48x72/e2e8f0/a0aec0?text=...';
      div.className = 'flex items-center p-2 border rounded-lg hover:bg-gray-100 cursor-pointer';
      div.innerHTML = `<img src="${cover}" class="w-12 h-18 object-cover rounded-md mr-4"><div><h4 class="font-semibold">${book.title}</h4><p class="text-sm text-gray-500">${book.author||''}</p></div>`;
      div.addEventListener('click', ()=> selectBookForListing(book));
      els.apiSearchResults.appendChild(div);
    }
  } finally { els.apiLoader.classList.add('hidden'); }
}

document.getElementById('manualAddForm').addEventListener('submit', e=>{
  e.preventDefault();
  const book = {
    source: 'manual',
    external_id: `MANUAL_${Date.now()}`,
    title: document.getElementById('manualTitle').value,
    author: document.getElementById('manualAuthor').value,
    cover_url: document.getElementById('manualCoverUrl').value || null
  };
  selectBookForListing(book);
  closeModal(els.manualAddModal);
  openModal(els.listingDetailsModal);
});

async function selectBookForListing(book){
  currentBook = book;
  els.listingBookCover.src = book.cover_url || 'https://placehold.co/128x192/e2e8f0/a0aec0?text=Kopertina';
  els.listingBookTitle.textContent = book.title;
  els.listingBookAuthor.textContent = book.author || '';
  closeModal(els.searchBookModal);
  openModal(els.listingDetailsModal);
}

els.listingType.addEventListener('change', (e)=>{
  const t = e.target.value;
  const priceContainer = document.getElementById('price-container');
  const quantityContainer = document.getElementById('quantity-container');
  const conditionContainer = document.getElementById('condition-container');
  if(t==='buy'){
    priceContainer.style.display='none';
    conditionContainer.style.display='none';
    quantityContainer.style.display='block';
  } else if (t==='digital'){
    priceContainer.style.display='block';
    conditionContainer.style.display='none';
    quantityContainer.style.display='block';
  } else {
    priceContainer.style.display='block';
    conditionContainer.style.display='block';
    quantityContainer.style.display='block';
  }
});

els.listingForm.addEventListener('submit', async (e)=>{
  e.preventDefault();
  if(!currentBook) return;
  // ensure book exists local
  const bookId = await ensureLocalBookId(currentBook);
  const type = els.listingType.value;
  const payload = {
    type, book_id: bookId,
    price: els.listingPrice.value ? Number(els.listingPrice.value) : null,
    quantity: els.listingQuantity.value ? Number(els.listingQuantity.value) : 1,
    condition: els.listingCondition.value,
    contact_name: els.sellerName.value,
    contact_phone: els.sellerPhone.value,
    contact_email: els.sellerEmail.value
  };
  await fetch(`${API_BASE}/api/listings`, {
    method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify(payload)
  });

  if ((type==='sell' || type==='digital') && payload.quantity && payload.price!=null){
    try{
      await fetch(`${API_BASE}/api/inventory`, {
        method:'POST', headers:{'Content-Type':'application/json'},
        body: JSON.stringify({
          book_id: bookId, quantity: payload.quantity, price: payload.price,
          condition: payload.condition, owner_name: payload.contact_name,
          owner_phone: payload.contact_phone, owner_email: payload.contact_email
        })
      });
    }catch{}
  }
  closeModal(els.listingDetailsModal);
});

// Admin (hidden): Shift + A to open
let adminToken = null;
document.addEventListener('keydown', (e)=>{
  if(e.shiftKey && e.key.toLowerCase()==='a'){ openAdmin(); }
});
async function openAdmin(){
  if(!adminToken){
    adminToken = prompt('Vendos ADMIN TOKEN:');
    if(!adminToken) return;
  }
  const content = document.getElementById('adminContent');
  content.innerHTML = '';
  openModal(els.adminModal);
  // simple list of latest listings for delete (server has no delete endpoint for listings in this lite build, only comments; kept for brevity)
  content.innerHTML = '<p class="text-sm text-gray-600">Ky panel ofron moderim komentesh për tani (DELETE/HIDE endpoint-et ekzistojnë). Integrim i fshirjes së listimeve mund të shtohet menjëherë nëse e do.</p>';
}
