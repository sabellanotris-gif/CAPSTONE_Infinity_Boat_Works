import { supabase, handleDbError, sendEmailNotification, API_BASE, ensureSession } from "./supabase.js";
import { displayBalance } from "./finance.js";

window.handleLogout = async function () {
  await supabase.auth.signOut();
  localStorage.clear();
  sessionStorage.clear();
  window.location.href = "index.html";
};

(async () => {
  const auth = await window.requireRole(["admin", "manager"]);
  if (!auth) return;
  window.currentRole = auth.profile.role;
})();

async function notifyOrderStatus(order, status, reason, extra) {
  try {
    const { data: { session } } = await supabase.auth.getSession();
    const token = session?.access_token;
    if (!token || !API_BASE) return;
    await fetch(API_BASE + "/notifications/order-status", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
      body: JSON.stringify(Object.assign({ orderId: order.orderId, status, reason }, extra || {}))
    });
  } catch (e) {
    console.error("Order status notification failed:", e);
  }
}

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

let orders = [];
const ordersGrid = document.getElementById('ordersGrid');
const totalContractsEl = document.getElementById('totalContracts');
const pendingSigningEl = document.getElementById('pendingSigningContracts');
const needsApprovalEl = document.getElementById('needsApprovalContracts');
const approvedContractsEl = document.getElementById('approvedContracts');
let currentFilter = 'All';
let viewingIndex = -1;

function statusColor(status) {
  if (status === 'Approved' || status === 'Completed') return 'green';
  if (status === 'Pending' || status === 'Pending Signing' || status === 'Under Review' || status === 'Schedule Proposed') return 'orange';
  if (status === 'Rejected' || status === 'Cancelled' || status === 'Schedule Rejected') return 'red';
  return 'orange';
}

function contractState(order) {
  if (order.contractStatus === 'Approved') return 'Contract Approved';
  if (order.adminSignature && order.contractStatus !== 'Approved') return 'Needs Approval';
  if (order.status === 'Pending Signing') return 'Pending Signing';
  if (order.status === 'Schedule Proposed') return 'Schedule Proposed';
  if (order.status === 'Approved' || order.status === 'Completed') return 'Awaiting Contract';
  return order.status || 'Pending';
}

function isContractRelevant(order) {
  const s = order.status || '';
  if (['Schedule Proposed', 'Pending Signing', 'Approved', 'Completed', 'Schedule Rejected'].includes(s)) return true;
  if (order.adminSignature || order.scannedContractUrl) return true;
  if (order.contractStatus && order.contractStatus !== 'Pending') return true;
  return false;
}

function showToast(msg, type) {
  if (window.showToast) return window.showToast(msg, type);
  alert(msg);
}

function normalizeOrder(o) {
  return Object.assign({}, o, {
    price: safeNum(o.price),
    totalPrice: safeNum(o.totalPrice),
    downpayment: safeNum(o.downpayment),
    remainingBalance: displayBalance(o),
  });
}

function filteredOrders() {
  const list = orders.filter(isContractRelevant);
  if (currentFilter === 'All') return list;
  return list.filter(o => {
    const state = contractState(o);
    if (currentFilter === 'Needs Approval') return state === 'Needs Approval';
    if (currentFilter === 'Contract Approved') return state === 'Contract Approved';
    return o.status === currentFilter;
  });
}

function updateSummary() {
  const list = orders.filter(isContractRelevant);
  if (totalContractsEl) totalContractsEl.textContent = String(list.length);
  if (pendingSigningEl) pendingSigningEl.textContent = String(list.filter(o => o.status === 'Pending Signing').length);
  if (needsApprovalEl) needsApprovalEl.textContent = String(list.filter(o => contractState(o) === 'Needs Approval').length);
  if (approvedContractsEl) approvedContractsEl.textContent = String(list.filter(o => o.contractStatus === 'Approved').length);
}

function renderOrders() {
  if (!ordersGrid) return;
  const list = filteredOrders();
  updateSummary();

  if (list.length === 0) {
    ordersGrid.innerHTML = '<div class="empty-state" style="grid-column:1/-1;padding:40px 24px;text-align:center;color:#64748b;background:#fff;border-radius:16px;border:1px solid #e5e7eb;"><i class="fa-regular fa-folder-open" style="font-size:28px;display:block;margin-bottom:10px;color:#94a3b8;"></i>No contracts found for this filter.</div>';
    return;
  }

  ordersGrid.innerHTML = list.map((order) => {
    const idx = orders.indexOf(order);
    const state = contractState(order);
    const color = state === 'Contract Approved' ? 'green'
      : (state === 'Needs Approval' ? 'orange'
      : statusColor(order.status));
    const schedule = window.parseContractSchedule ? window.parseContractSchedule(order) : { proposedSchedule: null };
    const proposed = schedule.proposedSchedule ? escapeHtml(schedule.proposedSchedule) : null;
    const canApproveContract = !!order.adminSignature && order.contractStatus !== 'Approved';
    const canApproveSchedule = order.status === 'Schedule Proposed' && (order.paymentPlan === 'full' || order.paymentPlan === 'Full Payment');
    const plan = order.paymentPlan ? escapeHtml(order.paymentPlan) : '';

    return `
      <div class="order-card">
        <div class="order-header">
          <h3>${escapeHtml(order.boat || 'Boat Order')}</h3>
          <span class="status ${color}">${escapeHtml(state)}</span>
        </div>
        <div class="contract-meta">
          <span class="meta-pill"><i class="fa-solid fa-hashtag"></i> ${escapeHtml(order.orderId)}</span>
          ${plan ? `<span class="meta-pill"><i class="fa-solid fa-credit-card"></i> ${plan}</span>` : ''}
        </div>
        <p><strong>Customer:</strong> ${escapeHtml(order.customerName || order.customer || 'N/A')}</p>
        <p><strong>Order Status:</strong> ${escapeHtml(order.status || 'N/A')}</p>
        <p><strong>Contract Status:</strong> ${escapeHtml(order.contractStatus || 'Pending')}</p>
        ${proposed ? `<p><strong>Proposed Schedule:</strong> ${proposed}</p>` : ''}
        <div class="card-actions">
          <a href="contract.html?orderId=${encodeURIComponent(order.orderId)}" class="approve-btn" style="text-decoration:none;display:inline-flex;align-items:center;gap:6px;"><i class="fa-solid fa-file-contract"></i> Open Contract</a>
          ${canApproveSchedule ? `<button class="approve-btn" onclick="window.approveSchedule(${idx})"><i class="fa-solid fa-calendar-check"></i> Approve Schedule</button>` : ''}
          ${canApproveContract ? `<button class="approve-btn" onclick="window.approveContract(${idx})"><i class="fa-solid fa-check"></i> Approve Contract</button>` : ''}
        </div>
      </div>
    `;
  }).join('');
}

function bindModal() {
  const modal = document.getElementById('viewModal');
  const closeBtn = document.getElementById('closeModal');
  if (closeBtn && modal) closeBtn.addEventListener('click', () => modal.classList.remove('show'));
  if (modal) modal.addEventListener('click', (e) => { if (e.target === modal) modal.classList.remove('show'); });
}

window.viewContractDetails = function (index) {
  const order = orders[index];
  if (!order) return;
  viewingIndex = index;
  const modal = document.getElementById('viewModal');
  const body = document.getElementById('modalBody');
  if (!modal || !body) return;

  const schedule = window.parseContractSchedule ? window.parseContractSchedule(order) : { proposedSchedule: null, proposedScheduleStatus: null };
  const rows = [
    ['Order ID', '#' + (order.orderId || '')],
    ['Customer', order.customerName || order.customer || 'N/A'],
    ['Email', order.customerEmail || order.email || 'N/A'],
    ['Boat', order.boat || 'N/A'],
    ['Order Status', order.status || 'N/A'],
    ['Contract Status', order.contractStatus || 'Pending'],
    ['Payment Plan', order.paymentPlan || 'N/A'],
    ['Downpayment', '₱' + safeNum(order.downpayment).toLocaleString()],
    ['Remaining Balance', '₱' + safeNum(order.remainingBalance).toLocaleString()],
    ['Proposed Schedule', schedule.proposedSchedule || '—'],
    ['Schedule Status', schedule.proposedScheduleStatus || '—'],
    ['Admin Signature', order.adminSignature || '—'],
    ['Contract Approved At', order.contractApprovedAt ? new Date(order.contractApprovedAt).toLocaleString() : '—'],
  ];

  const scanLink = order.scannedContractUrl
    ? `<p><a href="${escapeHtml(order.scannedContractUrl)}" target="_blank" rel="noopener" class="approve-btn" style="text-decoration:none;display:inline-flex;align-items:center;gap:6px;"><i class="fa-solid fa-file-pdf"></i> View Scanned Contract</a></p>`
    : '<p style="color:#64748b;">No scanned contract uploaded.</p>';

  body.innerHTML = `
    <div class="order-details-grid">
      ${rows.map(([k,v]) => `<div class="detail-item"><span class="detail-label">${escapeHtml(k)}</span><span class="detail-value">${escapeHtml(String(v))}</span></div>`).join('')}
    </div>
    <div class="contract-modal-actions">
      <a href="contract.html?orderId=${encodeURIComponent(order.orderId)}" class="approve-btn" style="text-decoration:none;display:inline-flex;align-items:center;gap:6px;"><i class="fa-solid fa-file-contract"></i> Open Contract Page</a>
      ${scanLink}
    </div>
  `;
  modal.classList.add('show');
};

async function refreshOrders() {
  try {
    const auth = await ensureSession();
    if (!auth) return;
    const { data, error } = await supabase.from("boat_orders").select("*").order("createdAt", { ascending: false });
    if (error) throw error;
    orders = (data || []).map(normalizeOrder);
    renderOrders();
  } catch (e) {
    console.error("Failed to load contracts:", e);
    if (ordersGrid) {
      ordersGrid.innerHTML = '<div class="empty-state" style="grid-column:1/-1;padding:32px;text-align:center;color:#b91c1c;background:#fff;border-radius:16px;border:1px solid #fecaca;">Failed to load contracts. Please refresh.</div>';
    }
  }
}

window.approveSchedule = async function (index) {
  const order = orders[index];
  if (!order) return;
  if (!confirm('Approve this contract signing schedule? The customer will be notified and can proceed to payment.')) return;

  try {
    const adminName = localStorage.getItem('loggedInUser') || 'Admin';
    const prevStatus = order.status;
    order.status = 'Approved';
    order.previousStatus = prevStatus;
    order.orderPhase = 'Contract Signed - Awaiting Payment';
    order.adminSignature = adminName;
    if (!order.progress) order.progress = 0;

    const { error } = await handleDbError(
      supabase.from("boat_orders").update({
        status: "Approved",
        progress: 0,
        orderPhase: "Contract Signed - Awaiting Payment",
        adminSignature: adminName,
        materialsDeducted: !!order.materialsDeducted
      }).eq("orderId", order.orderId),
      "Approving schedule"
    );
    if (error) { await refreshOrders(); return; }

    sendEmailNotification('schedule_approved', order.email, { customerName: order.customer, orderId: order.orderId, boat: order.boat });
    notifyOrderStatus(order, 'Approved', '', { phase: 'Contract Signed - Awaiting Payment' });
    renderOrders();
    showToast('Schedule approved. Customer can now proceed with payment.', 'success');
  } catch (e) {
    console.error(e);
    showToast('Failed to approve schedule.', 'error');
  }
};

window.approveContract = async function (index) {
  const order = orders[index];
  if (!order) return;
  if (!confirm('Approve this contract? This confirms the signed contract has been reviewed.')) return;
  try {
    const { data: { session } } = await supabase.auth.getSession();
    const token = session?.access_token;
    const res = await fetch((API_BASE || '') + '/orders/' + encodeURIComponent(order.orderId) + '/contract-approve', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) { alert(body.error || 'Failed to approve contract'); return; }
    showToast('Contract approved.', 'success');
    await refreshOrders();
  } catch (e) {
    console.error(e);
    alert('Failed to approve contract.');
  }
};

function bindFilters() {
  document.querySelectorAll('.filter-btn[data-filter]').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.filter-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      currentFilter = btn.getAttribute('data-filter') || 'All';
      renderOrders();
    });
  });
}

async function init() {
  bindModal();
  bindFilters();
  await refreshOrders();

  // Realtime refresh
  try {
    const channel = supabase.channel('dashcontracts-realtime');
    channel
      .on('postgres_changes', { event: '*', schema: 'public', table: 'boat_orders' }, () => {
        refreshOrders();
      })
      .subscribe();
  } catch (e) {
    // ignore realtime errors
  }
}

init();
