import { supabase } from "./supabase.js";

window.handleLogout = async function () {
  await supabase.auth.signOut();
  localStorage.clear();
  sessionStorage.clear();
  window.location.href = "index.html";
};

function safeNum(val) {
  if (val == null) return 0;
  if (typeof val === 'number') return val;
  const cleaned = String(val).replace(/[₱,$,\s]/g, '');
  const n = parseFloat(cleaned);
  return isNaN(n) ? 0 : n;
}

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function statusInfo(order) {
  const s = order.status || '';
  const cs = order.contractStatus || 'Pending';
  if (cs === 'Approved') return { label: 'Contract Approved', cls: 'green' };
  if (s === 'Pending Signing') return { label: 'Ready to Sign', cls: 'amber' };
  if (s === 'Schedule Proposed') return { label: 'Schedule Proposed', cls: 'blue' };
  if (s === 'Approved' || s === 'Completed') return { label: 'Signed / In Progress', cls: 'blue' };
  if (s === 'Cancelled' || s === 'Rejected' || s === 'Schedule Rejected') return { label: s, cls: 'red' };
  return { label: s || 'Pending', cls: 'gray' };
}

function isContractRelevant(order) {
  const s = order.status || '';
  if (['Schedule Proposed', 'Pending Signing', 'Approved', 'Completed', 'Schedule Rejected', 'Cancelled', 'Rejected'].includes(s)) return true;
  if (order.adminSignature || order.scannedContractUrl) return true;
  if (order.contractStatus && order.contractStatus !== 'Pending') return true;
  // Also show pending orders that have a price (contract will be created) - useful visibility
  if (s === 'Pending' || s === 'Under Review') return true;
  return false;
}

function formatDate(value) {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return d.toLocaleDateString('en-PH', { year: 'numeric', month: 'short', day: 'numeric' });
}

function render(orders) {
  const listEl = document.getElementById('contractsList');
  const totalEl = document.getElementById('mcTotal');
  const pendingEl = document.getElementById('mcPending');
  const approvedEl = document.getElementById('mcApproved');
  if (!listEl) return;

  const list = (orders || []).filter(isContractRelevant);
  if (totalEl) totalEl.textContent = String(list.length);
  if (pendingEl) pendingEl.textContent = String(list.filter(o => o.status === 'Pending Signing' || o.status === 'Schedule Proposed').length);
  if (approvedEl) approvedEl.textContent = String(list.filter(o => o.contractStatus === 'Approved').length);

  if (list.length === 0) {
    listEl.innerHTML = `
      <div class="contracts-empty">
        <i class="fa-regular fa-folder-open"></i>
        <p>No contracts yet. Once you place an order, your contract will appear here.</p>
      </div>
    `;
    return;
  }

  listEl.innerHTML = list.map(order => {
    const st = statusInfo(order);
    const schedule = window.parseContractSchedule ? window.parseContractSchedule(order) : { proposedSchedule: null };
    const proposed = schedule.proposedSchedule || null;
    const total = safeNum(order.totalPrice || order.price);
    const plan = order.paymentPlan || '—';
    const canOpenContract = ['Schedule Proposed', 'Pending Signing', 'Approved', 'Completed', 'Schedule Rejected'].includes(order.status || '') || order.adminSignature || order.scannedContractUrl;

    return `
      <article class="contract-card">
        <div class="contract-card-top">
          <div>
            <h3>${escapeHtml(order.boat || 'Boat Order')}</h3>
            <div class="contract-id">Order #${escapeHtml(order.orderId || '')}</div>
          </div>
          <span class="status-pill ${st.cls}">${escapeHtml(st.label)}</span>
        </div>

        <div class="contract-meta">
          <div class="meta-item">
            <span>Contract Status</span>
            <strong>${escapeHtml(order.contractStatus || 'Pending')}</strong>
          </div>
          <div class="meta-item">
            <span>Payment Plan</span>
            <strong>${escapeHtml(plan)}</strong>
          </div>
          <div class="meta-item">
            <span>Total Price</span>
            <strong>₱${total.toLocaleString()}</strong>
          </div>
          <div class="meta-item">
            <span>Signing Schedule</span>
            <strong>${escapeHtml(proposed || 'Not scheduled yet')}</strong>
          </div>
        </div>

        <div class="contract-actions">
          ${canOpenContract
            ? `<a class="btn-primary-link" href="contract.html?orderId=${encodeURIComponent(order.orderId)}"><i class="fa-solid fa-file-contract"></i> View Contract</a>`
            : `<span class="btn-secondary-link" style="opacity:.7;cursor:default;"><i class="fa-regular fa-clock"></i> Contract not ready yet</span>`
          }
          <a class="btn-secondary-link" href="home.html#projectsSection"><i class="fa-solid fa-ship"></i> View Project</a>
        </div>
      </article>
    `;
  }).join('');
}

async function init() {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) {
    window.location.href = "login.html";
    return;
  }

  try {
    // RLS should limit this to the customer's own orders; filter by user id as well for safety.
    const { data, error } = await supabase
      .from("boat_orders")
      .select("*")
      .eq("userId", session.user.id)
      .order("createdAt", { ascending: false });

    if (error) throw error;
    render(data || []);
  } catch (e) {
    console.error("Failed to load contracts:", e);
    const listEl = document.getElementById('contractsList');
    if (listEl) {
      listEl.innerHTML = `
        <div class="contracts-empty">
          <i class="fa-solid fa-circle-exclamation"></i>
          <p>Could not load your contracts right now. Please refresh the page.</p>
        </div>
      `;
    }
  }
}

init();
