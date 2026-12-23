import { supabase, handleDbError, sendEmailNotification, API_BASE, ensureSession } from "./supabase.js";
import { getBoatBom } from "./boatData.js";
import { displayBalance } from "./finance.js";

window.handleLogout = async function () {
  await supabase.auth.signOut();
  localStorage.clear();
  sessionStorage.clear();
  window.location.href = "index.html";
};

// Session & role guard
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
let profilePhoneMap = {};
const ordersGrid = document.getElementById('ordersGrid');
const totalOrders = document.getElementById('totalOrders');
const pendingOrders = document.getElementById('pendingOrders');
const approvedOrders = document.getElementById('approvedOrders');
const completedOrders = document.getElementById('completedOrders');

let revisionTargetIndex = -1;

/* Live 3D preview for the order modal (admin + manager). */
let orderBoatViewer = null;
let viewingOrderIndex = -1;

function orderViewerColors(cfg = {}) {
    const hull = cfg.color || cfg.hullColor || cfg.lowerHullColor || '';
    return {
        hull,
        body: hull,
        door: hull,
        roof: cfg.roofColor || '',
        deck: cfg.floorColor || cfg.deckColor || '',
        floor: cfg.floorColor || cfg.deckColor || '',
        lowerHull: cfg.lowerHullColor || '',
        rail: cfg.railColor || '',
    };
}

function customConfigDimensions(cfg = {}) {
    const stdLength = 19.5;
    const stdBeam = 4.2;
    const len = Number(cfg.length);
    const beam = Number(cfg.beam || cfg.width);
    const clamp = (v) => Math.min(1.2, Math.max(0.8, v));
    return {
        lengthFactor: Number.isFinite(len) && len > 0 ? clamp(len / stdLength) : 1,
        beamFactor: Number.isFinite(beam) && beam > 0 ? clamp(beam / stdBeam) : 1,
    };
}

function applyCustomViewerDetails(viewer, cfg = {}) {
    if (!viewer) return;
    if (typeof viewer.setName === 'function') {
        const text = String(cfg.boatName || '').trim();
        if (text) {
            const sizeScale = Number(cfg.boatNameSize);
            const position = Number(cfg.boatNamePosition);
            const y = Number(cfg.boatNameY);
            viewer.setName(text, cfg.boatNameFont || 'Impact', cfg.boatNameColor || '#ffffff', [], {
                sizeScale: Number.isFinite(sizeScale) ? sizeScale / 100 : 1,
                position: Number.isFinite(position) ? position / 100 : 0,
                y: Number.isFinite(y) && cfg.boatNameY !== null ? y : null,
            });
        } else {
            viewer.clearName();
        }
    }
    if (typeof viewer.setFlag === 'function') {
        const type = cfg.flagType || 'none';
        if (type !== 'none') {
            const placements = Array.isArray(cfg.flagPlacements) && cfg.flagPlacements.length ? cfg.flagPlacements : ['stern'];
            viewer.setFlag(type, cfg.flagImage || '', placements);
        } else {
            viewer.clearFlag();
        }
    }
}

function viewedOrder() {
    return viewingOrderIndex >= 0 ? orders[viewingOrderIndex] : null;
}

function destroyOrderViewer() {
    if (window.closeThreeFullscreen) window.closeThreeFullscreen();
    if (!orderBoatViewer) return;
    try { orderBoatViewer.destroy(); } catch (e) { /* non-fatal */ }
    orderBoatViewer = null;
}

function updateOrderPlayBtn(rotating) {
    const btn = document.getElementById('orderPlayBtn');
    if (!btn) return;
    btn.textContent = rotating ? '⏸ Pause 360°' : '▶ Rotate 360°';
    btn.setAttribute('aria-pressed', rotating ? 'true' : 'false');
}

window.showOrderPhoto = function () {
    const img = document.getElementById('orderPreviewImg');
    const mount = document.getElementById('orderThreeMount');
    const play = document.getElementById('orderPlayBtn');
    destroyOrderViewer();
    if (img) img.style.display = '';
    if (mount) { mount.style.display = 'none'; mount.innerHTML = ''; }
    if (play) play.style.display = 'none';
};

window.showOrderThree = async function () {
    const order = viewedOrder();
    const mount = document.getElementById('orderThreeMount');
    const img = document.getElementById('orderPreviewImg');
    const play = document.getElementById('orderPlayBtn');
    if (!order || !mount) return;

    destroyOrderViewer();
    if (img) img.style.display = 'none';
    mount.style.display = 'block';
    mount.innerHTML = '';
    if (play) { play.style.display = 'block'; play.textContent = '▶ Rotate 360°'; }

    try {
        const { createBoatViewer } = await import('./boatViewer.js');
        if (!mount.isConnected || viewedOrder() !== order) return;
        const cfg = order.customConfig || {};
        orderBoatViewer = createBoatViewer(mount, {
            colors: orderViewerColors(cfg),
            dimensions: customConfigDimensions(cfg),
            background: 0xeef3f8,
            autoRotate: true,
            onAutoRotateChange: updateOrderPlayBtn,
        });
        applyCustomViewerDetails(orderBoatViewer, cfg);
        updateOrderPlayBtn(orderBoatViewer.isAutoRotating());
    } catch (e) {
        console.error('[orders] 3D viewer failed:', e);
        mount.innerHTML = '<div style="display:flex;align-items:center;justify-content:center;height:100%;font-size:12px;color:#b91c1c;">3D view unavailable.</div>';
    }
};

window.toggleOrderRotation = function () {
    if (!orderBoatViewer) return;
    updateOrderPlayBtn(orderBoatViewer.toggleAutoRotate());
};

window.openOrderThreeFullscreen = async function () {
    if (!orderBoatViewer) await window.showOrderThree();
    if (!orderBoatViewer) return;
    const mount = document.getElementById('orderThreeMount');
    if (!mount) return;
    const order = viewedOrder();
    window.openThreeFullscreen({
        viewer: orderBoatViewer,
        mount,
        title: (order?.boatName || 'Custom Boat') + ' — 3D Preview',
    });
};

function renderOrders(filter) {
    if (!ordersGrid) return;

    let displayOrders = orders;
    if (filter && filter !== 'All') {
        if (filter === 'Rejected') {
            // Rejected boats can end up with either status, or a rejected review status.
            displayOrders = orders.filter(o => o.status === 'Rejected' || o.status === 'Schedule Rejected' || String(o.reviewStatus || '').toLowerCase() === 'rejected');
        } else {
            displayOrders = orders.filter(o => o.status === filter);
        }
    }

    ordersGrid.innerHTML = '';
    updateSummary();

    if (displayOrders.length === 0) {
        ordersGrid.innerHTML = '<div class="empty-orders"><h2>No Orders Found</h2><p>Waiting for customer submissions.</p></div>';
        return;
    }

    displayOrders.forEach((order) => {
        const realIndex = orders.indexOf(order);
        const statusClass = getStatusClass(order.status);
        const isCustom = order.buildType === 'custom';
        const isUnderReview = order.status === 'Under Review';
        const isPendingSigning = order.status === 'Pending Signing';
        const isCancellationRequested = order.status === 'Cancellation Requested';
        const isCancelled = order.status === 'Cancelled';
        const schedule = window.parseContractSchedule(order);

        const safeImg = window.boatImageFor(order);
        const safeName = order.boatName || 'Boat';
        const safeCustomer = order.customerName || 'Unknown';
        const safePayment = order.paymentMethod || 'N/A';
        const safeBuildTime = order.buildTime || 'N/A';
        const safeProgress = order.progress || 0;
        ordersGrid.innerHTML += `
        <div class="order-card">
            <img src="${escapeHtml(safeImg)}" alt="Boat" onerror="boatImageOnError(this)">
            <div class="order-info">
                <div class="order-top">
                    <div>
                        <h2>${safeName}</h2>
                        <p class="customer-name">Customer: ${safeCustomer}</p>
                        ${isCustom ? '<span class="custom-badge">CUSTOM BUILD</span>' : ''}
                    </div>
                    <span class="status ${statusClass}">${order.status}</span>
                </div>
                <div class="order-details">
                    <div><h4>Price</h4><p>₱${safeNum(order.boatPrice).toLocaleString()}</p></div>
                    <div><h4>Payment</h4><p>${safePayment}</p></div>
                    <div><h4>Build Time</h4><p>${safeBuildTime}</p></div>
                    <div><h4>Remaining</h4><p>₱${safeNum(displayBalance(order)).toLocaleString()}</p></div>
                </div>
                <div class="progress-area">
                    <div class="progress-top"><span>Progress</span><span>${safeProgress}%</span></div>
                    <div class="progress-bar"><div class="progress-fill" style="width:${safeProgress}%"></div></div>
                </div>
                ${isCustom && order.customConfig ? `
                <div class="config-panel">
                    <h3><i class="fa-solid fa-gear"></i> CUSTOM CONFIGURATION</h3>
                    <div class="config-grid">
                        <span>Length: ${order.customConfig.length || 'N/A'}m</span>
                        <span>Beam: ${order.customConfig.beam || order.customConfig.width || 'N/A'}m</span>
                        ${order.customConfig.items ? order.customConfig.items.map(i => `
                        <span>${i.name}: ₱${safeNum(i.amount).toLocaleString()}</span>
                        `).join('') : `
                        <span>Engine: ₱${safeNum(order.customConfig.engine).toLocaleString()}</span>
                        ${order.customConfig.seats ? `<span>Seats: ${order.customConfig.seats}</span>` : ''}
                        ${order.customConfig.led ? `<span>LED: ₱${safeNum(order.customConfig.led).toLocaleString()}</span>` : ''}
                        `}
                        <span>Hull Color: ${order.customConfig.hullColorName || order.customConfig.color || 'N/A'}</span>
                        ${order.customConfig.floorColorName || order.customConfig.deckColorName ? `<span>Floor Color: ${order.customConfig.floorColorName || order.customConfig.deckColorName}</span>` : ''}
                        <span>Roof Color: ${order.customConfig.roofColorName || 'N/A'}</span>
                        <span>Lower Hull Color: ${order.customConfig.lowerHullColorName || 'N/A'}</span>
                        <span>Rail Color: ${order.customConfig.railColorName || 'N/A'}</span>
                    </div>
                </div>` : ''}
                ${schedule ? `
                <div class="schedule-panel">
                    <h3><i class="fa-solid fa-calendar-check"></i> CONTRACT SIGNING SCHEDULE</h3>
                    <div class="schedule-grid">
                        <span>Date: ${window.formatScheduleDateTime(schedule.date, schedule.time)}</span>
                        <span>Location: ${schedule.location || 'N/A'}</span>
                        ${schedule.notes ? `<span class="full-width">Notes: ${schedule.notes}</span>` : ''}
                    </div>
                </div>` : ''}
                ${order.reviewFeedback ? `
                <div class="feedback-panel warning">
                    <h4><i class="fa-solid fa-pen"></i> REVISION FEEDBACK</h4>
                    <p>${order.reviewFeedback}</p>
                </div>` : ''}
                ${isCancellationRequested && !order.cancelPaidAt ? `
                <div class="feedback-panel danger">
                    <h4><i class="fa-solid fa-triangle-exclamation"></i> CANCELLATION REQUESTED</h4>
                    <p><strong>Previous Status:</strong> ${order.previousStatus || "N/A"}</p>
                    <p><strong>Reason:</strong> ${order.cancelReason || "N/A"}</p>
                    <p><strong>Signed by:</strong> ${order.cancelSignature || "N/A"}</p>
                    ${order.cancelFee ? `<p class="fee-label"><strong>Cancellation Fee:</strong> ₱${safeNum(order.cancelFee).toLocaleString()}</p>` : '<p class="no-fee"><strong>No cancellation fee</strong></p>'}
                    ${order.cancelMaterials ? `
                    <div class="materials-list">
                        <strong>Materials allocated:</strong>
                        <ul>${order.cancelMaterials.map(m => '<li>' + m + '</li>').join('')}</ul>
                    </div>` : ''}
                </div>` : isCancellationRequested && order.cancelPaidAt ? `
                <div class="feedback-panel muted">
                    <h4><i class="fa-solid fa-check-circle"></i> CANCELLATION FEE PAID — AUTO-CANCELLED</h4>
                    <p><strong>Reason:</strong> ${order.cancelReason || "N/A"}</p>
                    <p><strong>Signed by:</strong> ${order.cancelSignature || "N/A"}</p>
                    ${order.cancelFee ? `<p class="fee-label"><strong>Cancellation Fee Paid:</strong> ₱${safeNum(order.cancelFee).toLocaleString()}</p>` : ''}
                    <p class="fee-paid"><strong>Paid At:</strong> ${new Date(order.cancelPaidAt).toLocaleString()}</p>
                    <p style="margin-top:8px;color:#64748b;font-size:12px;">This order was automatically cancelled after the customer paid the cancellation fee.</p>
                </div>` : isCancelled ? `
                <div class="feedback-panel muted">
                    <h4><i class="fa-solid fa-ban"></i> CANCELLED</h4>
                    <p><strong>Reason:</strong> ${order.cancelReason || "N/A"}</p>
                    <p><strong>Signed by:</strong> ${order.cancelSignature || "N/A"}</p>
                    ${order.cancelFee ? `<p class="fee-label"><strong>Cancellation Fee:</strong> ₱${safeNum(order.cancelFee).toLocaleString()}</p>` : ''}
                    ${order.cancelPaidAt ? `<p class="fee-paid"><strong>Fee Paid At:</strong> ${new Date(order.cancelPaidAt).toLocaleString()}</p>` : ''}
                </div>` : ''}
                ${order.cancelRejectFeedback ? `
                <div class="feedback-panel success">
                    <h4>Cancellation Rejected</h4>
                    <p>${order.cancelRejectFeedback}</p>
                </div>` : ''}
                <div class="actions">
                    ${window.currentRole === 'manager' ? '' : `
                    ${isCancellationRequested && !order.cancelPaidAt ? `
                        <button class="approve-btn" onclick="approveCancellation(${realIndex})"><i class="fa-solid fa-check"></i> Approve Cancellation</button>
                        <button class="reject-btn" onclick="rejectCancellation(${realIndex})"><i class="fa-solid fa-times"></i> Reject Cancellation</button>
                    ` : isUnderReview ? `
                        <button class="approve-btn" onclick="approveCustom(${realIndex})"><i class="fa-solid fa-check"></i> Approve Design</button>
                        <button class="revision-btn" onclick="requestRevision(${realIndex})"><i class="fa-solid fa-pen"></i> Request Revision</button>
                    ` : isPendingSigning ? `
                        <button class="approve-btn" onclick="approveSchedule(${realIndex})"><i class="fa-solid fa-check"></i> Approve Schedule</button>
                        <button class="revision-btn" onclick="rejectSchedule(${realIndex})"><i class="fa-solid fa-pen"></i> Reject Schedule</button>
                    ` : (order.status === 'Pending' || order.status === 'Revision Required') ? `
                        <button class="approve-btn" onclick="approveOrder(${realIndex})"><i class="fa-solid fa-check"></i> Approve</button>
                        <button class="revision-btn" onclick="requestRevision(${realIndex})"><i class="fa-solid fa-pen"></i> Request Revision</button>
                    ` : ''}
                    `}
                    <button class="view-btn" onclick="viewOrder(${realIndex})"><i class="fa-solid fa-eye"></i> View</button>
                </div>
            </div>
        </div>`;
    });
}

function getStatusClass(status) {
    if (status === 'Approved' || status === 'Completed') return 'approved';
    if (status === 'Rejected' || status === 'Schedule Rejected') return 'rejected';
    if (status === 'Cancelled') return 'rejected';
    return 'pending';
}

async function decrementInventory(itemId, qty) {
  if (!itemId) return;
  const { data } = await supabase.from("inventory").select("stock").eq("id", itemId).single();
  if (data) {
    await supabase.from("inventory").update({ stock: Math.max(0, data.stock - qty) }).eq("id", itemId);
  }
}

async function checkAndDeductByIds(items) {
  const ids = items.map(i => i.id).filter(Boolean);
  if (ids.length === 0) return { ok: true, msg: "" };
  const { data: rows, error } = await supabase.from("inventory").select("id, name, stock").in("id", ids);
  if (error) return { ok: false, msg: "Could not load inventory." };
  const byId = {};
  (rows || []).forEach(r => { byId[r.id] = r; });

  const short = [];
  items.forEach(i => {
    if (!i.id) return;
    const row = byId[i.id];
    if (!row) { short.push(i.name + " (not found)"); return; }
    if ((row.stock || 0) < i.qty) short.push(row.name + " (need " + i.qty + ", have " + (row.stock || 0) + ")");
  });
  if (short.length) return { ok: false, msg: "Insufficient stock: " + short.join(", ") + ". Restock in Inventory first." };

  for (const i of items) {
    if (!i.id || !byId[i.id]) continue;
    await supabase.from("inventory").update({ stock: Math.max(0, (byId[i.id].stock || 0) - i.qty) }).eq("id", i.id);
  }
  return { ok: true, msg: "" };
}

async function checkAndDeductBom(bom) {
  const names = Object.keys(bom);
  const { data: rows, error } = await supabase.from("inventory").select("id, name, stock").in("name", names);
  if (error) { console.error("BOM lookup failed:", error); return { ok: false, msg: "Could not load inventory." }; }
  const byName = {};
  (rows || []).forEach(r => { byName[r.name] = r; });

  const missing = [];
  names.forEach(n => {
    if (!byName[n]) missing.push(n);
  });
  if (missing.length) {
    return { ok: false, msg: "Inventory items not found: " + missing.join(", ") };
  }

  const short = [];
  names.forEach(n => {
    const need = bom[n];
    const have = byName[n].stock || 0;
    if (have < need) short.push(n + " (need " + need + ", have " + have + ")");
  });
  if (short.length) {
    return { ok: false, msg: "Insufficient stock: " + short.join(", ") + ". Restock in Inventory first." };
  }

  for (const n of names) {
    await supabase.from("inventory").update({ stock: Math.max(0, (byName[n].stock || 0) - bom[n]) }).eq("id", byName[n].id);
  }
  return { ok: true, msg: "" };
}

async function deductMaterials(order) {
  if (order.materialsDeducted) return { ok: true, already: true, msg: "" };
  if (!order || order.status !== "Approved") return { ok: true, already: true, msg: "" };

  let result = { ok: true, msg: "" };

  if (order.customConfig) {
    const cfg = order.customConfig;
    const items = [];
    if (cfg.engineItem) items.push({ id: cfg.engineItem, qty: 1, name: cfg.engineName || "Engine" });
    if (cfg.ledItem) items.push({ id: cfg.ledItem, qty: 1, name: cfg.ledName || "LED" });
    const seatQty = parseInt(cfg.seats) || 0;
    if (cfg.seatsItem && seatQty > 0) items.push({ id: cfg.seatsItem, qty: seatQty, name: cfg.seatsName || "Seats" });
    result = await checkAndDeductByIds(items);
  } else {
    const bom = getBoatBom(order.boatName || "");
    if (bom) result = await checkAndDeductBom(bom);
    else return { ok: true, already: true, msg: "" };
  }

  if (result.ok) {
    order.materialsDeducted = true;
    const flag = await handleDbError(
      supabase.from("boat_orders").update({ materialsDeducted: true }).eq("orderId", order.orderId),
      "Mark materials deducted"
    );
    if (flag?.error) {
      return {
        ok: false,
        msg: "Stock was deducted but this order could not be flagged as deducted, so approving it again would deduct twice. Do not retry — ask an administrator to reconcile the stock."
      };
    }
  }
  return result;
}

async function createTeamForOrder(orderId) {
  try {
    const token = await ensureSession();
    if (!token) return { ok: false, msg: "No session" };
    const res = await fetch(API_BASE + "/workers/assign-team/" + orderId, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + token
      }
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, msg: data?.error || "Create team failed" };
    return { ok: true, count: data?.count || 0, workers: data?.workers || 0, required: data?.required || 0, skipped: data?.skipped || [] };
  } catch (e) {
    console.error("Create team failed:", e);
    return { ok: false, msg: e?.message || "Create team failed" };
  }
}

async function approveOrder(index) {
    const order = orders[index];
    const oldStatus = order.status;
    order.status = 'Pending Signing';
    order.progress = 0;
    order.orderPhase = 'Contract Proposed - Awaiting Customer Signature';
    const result = await handleDbError(
        supabase.from("boat_orders").update({ status: "Pending Signing", progress: 0, orderPhase: "Contract Proposed - Awaiting Customer Signature" }).eq("orderId", order.orderId),
        "Approve order"
    );
    if (result?.error) {
        order.status = oldStatus; order.progress = 0; order.orderPhase = oldStatus;
        return;
    }
    sendEmailNotification({ type: "status_changed", recipient: order.customerEmail, data: order });
    showToast('Order accepted. Contract has been proposed to the customer for signing.', 'success');
    renderOrders(getActiveFilter());
}

async function requestRevisionModal(index) {
    revisionTargetIndex = index;
    document.getElementById('revisionFeedback').value = '';
    document.getElementById('revisionModal').classList.add('show');
}

async function approveCancellation(index) {
    if (!confirm('Approve this cancellation request? This will permanently cancel the order.')) return;
    const order = orders[index];
    const oldStatus = order.status;
    order.status = 'Cancelled';
    order.orderPhase = 'Cancelled';
    order.progress = 0;
    order.remainingBalance = 0;
    order.cancelApprovedAt = new Date().toISOString();
    const result = await handleDbError(
        supabase.from("boat_orders").update({ status: "Cancelled", orderPhase: "Cancelled", progress: 0, remainingBalance: 0, cancelApprovedAt: new Date().toISOString() }).eq("orderId", order.orderId),
        "Approve cancellation"
    );
    if (result?.error) { order.status = oldStatus; order.orderPhase = oldStatus; return; }
    sendEmailNotification({ type: "status_changed", recipient: order.customerEmail, data: order });
    await notifyOrderStatus(order, 'Cancelled');
    showToast('Cancellation approved. Order has been cancelled.', 'success');
    renderOrders(getActiveFilter());
}

async function rejectCancellation(index) {
    const feedback = prompt('Enter reason for rejecting the cancellation request:');
    if (feedback === null) return;
    if (!feedback.trim()) { alert('Please provide a reason.'); return; }
    const order = orders[index];
    const oldStatus = order.status;
    // Older cancellation requests could store the request status itself as
    // "previousStatus". Never restore an order to a cancellation status when
    // rejecting — fall back to Approved (the only status cancellable from the
    // customer side).
    const storedPrev = order.previousStatus;
    const prevStatus = storedPrev && storedPrev !== 'Cancellation Requested' && storedPrev !== 'Cancelled'
        ? storedPrev
        : 'Approved';
    order.status = prevStatus;
    order.cancelRejectFeedback = feedback.trim();
    order.cancelRejectedAt = new Date().toISOString();
    const result = await handleDbError(
        supabase.from("boat_orders").update({ status: prevStatus, previousStatus: prevStatus, cancelRejectFeedback: feedback.trim(), cancelRejectedAt: new Date().toISOString() }).eq("orderId", order.orderId),
        "Reject cancellation"
    );
    if (result?.error) { order.status = oldStatus; return; }
    sendEmailNotification({ type: "status_changed", recipient: order.customerEmail, data: order });
    alert('Cancellation request rejected. Order returned to "' + prevStatus + '" status.');
    renderOrders(getActiveFilter());
}

async function approveCustom(index) {
    const order = orders[index];
    const oldStatus = order.status;
    order.status = 'Approved';
    order.progress = 0;
    order.orderPhase = 'Custom Design Approved';
    order.reviewFeedback = '';
    order.reviewStatus = 'approved';
    const deduction = await deductMaterials(order);
    if (!deduction.ok) {
        order.status = oldStatus;
        alert("Cannot approve: " + deduction.msg);
        return;
    }
    const result = await handleDbError(
        supabase.from("boat_orders").update({ status: "Approved", progress: 0, orderPhase: "Custom Design Approved", reviewFeedback: "", reviewStatus: "approved", materialsDeducted: !!order.materialsDeducted }).eq("orderId", order.orderId),
        "Approve custom design"
    );
    if (result?.error) { order.status = oldStatus; return; }
    sendEmailNotification({ type: "status_changed", recipient: order.customerEmail, data: order });
    showToast('Custom design approved! Customer can now proceed to finalize the order.', 'success');
    renderOrders(getActiveFilter());
}

async function requestRevision(index) {
    revisionTargetIndex = index;
    document.getElementById('revisionFeedback').value = '';
    document.getElementById('revisionModal').classList.add('show');
}

async function approveSchedule(index) {
    if (!confirm('Approve this contract signing schedule? The customer will be notified and can proceed to payment.')) return;
    const order = orders[index];
    // Admin/company representative digital signature (required for the
    // contract agreement). Captured here, but this only approves the
    // signing schedule — the contract itself is approved later, after
    // the admin reviews the uploaded scanned contract.
    const adminNameInput = prompt('Enter the admin/company representative full name as signature:');
    if (adminNameInput === null) return;
    const adminName = adminNameInput.trim();
    if (adminName.length < 2) { alert('Please enter the admin full name as signature (at least 2 characters).'); return; }
    const oldStatus = order.status;
    order.status = 'Approved';
    order.progress = 0;
    order.orderPhase = 'Contract Signed - Awaiting Payment';
    const deduction = await deductMaterials(order);
    if (!deduction.ok) {
        order.status = oldStatus;
        alert("Cannot approve: " + deduction.msg);
        return;
    }
    const result = await handleDbError(
        supabase.from("boat_orders").update({ status: "Approved", progress: 0, orderPhase: "Contract Signed - Awaiting Payment", adminSignature: adminName, materialsDeducted: !!order.materialsDeducted }).eq("orderId", order.orderId),
        "Approve schedule"
    );
    if (result?.error) { order.status = oldStatus; return; }
    sendEmailNotification({ type: "status_changed", recipient: order.customerEmail, data: order });
    const assigned = await createTeamForOrder(order.orderId);
    if (assigned.ok) {
        showToast('Schedule approved. Build team created (' + (assigned.workers || 0) + ' of ' + (assigned.required || 0) + ' required workers).', 'success');
    } else {
        showToast('Schedule approved! Use Create Team in the Boat Progress page.', 'success');
    }
    renderOrders(getActiveFilter());
}

async function rejectSchedule(index) {
    const reason = prompt('Enter reason for rejecting the schedule:');
    if (reason === null) return;
    if (!reason.trim()) { alert('Please provide a reason.'); return; }
    const order = orders[index];
    const oldStatus = order.status;
    order.status = 'Schedule Rejected';
    order.orderPhase = 'Schedule Rejected';
    order.reviewFeedback = reason.trim();
    order.remainingBalance = 0;
    const result = await handleDbError(
        supabase.from("boat_orders").update({ status: "Schedule Rejected", orderPhase: "Schedule Rejected", reviewFeedback: reason.trim(), remainingBalance: 0 }).eq("orderId", order.orderId),
        "Reject schedule"
    );
    if (result?.error) { order.status = oldStatus; return; }
    sendEmailNotification({ type: "status_changed", recipient: order.customerEmail, data: order });
    await notifyOrderStatus(order, 'Schedule Rejected', reason);
    alert('Schedule rejected. Customer will be notified with the reason.');
    renderOrders(getActiveFilter());
}

document.getElementById('submitRevisionBtn').addEventListener('click', async () => {
    if (revisionTargetIndex < 0 || revisionTargetIndex >= orders.length) {
        alert('No order selected for revision.');
        return;
    }
    const feedback = document.getElementById('revisionFeedback').value.trim();
    if (!feedback) {
        alert('Please provide revision feedback.');
        return;
    }
    const order = orders[revisionTargetIndex];
    const oldStatus = order.status;
    order.status = 'Revision Required';
    order.orderPhase = 'Revision Requested';
    order.reviewFeedback = feedback;
    order.reviewStatus = 'revision';
    const result = await handleDbError(
        supabase.from("boat_orders").update({ status: "Revision Required", orderPhase: "Revision Requested", reviewFeedback: feedback, reviewStatus: "revision" }).eq("orderId", order.orderId),
        "Submit revision"
    );
    if (result?.error) { order.status = oldStatus; return; }
    sendEmailNotification({ type: "status_changed", recipient: order.customerEmail, data: order });
    document.getElementById('revisionModal').classList.remove('show');
    showToast('Revision request sent to customer.', 'info');
    renderOrders(getActiveFilter());
});

document.getElementById('closeRevisionModal').addEventListener('click', () => {
    document.getElementById('revisionModal').classList.remove('show');
});

document.getElementById('revisionModal').addEventListener('click', (e) => {
    if (e.target === document.getElementById('revisionModal')) {
        document.getElementById('revisionModal').classList.remove('show');
    }
});

function viewOrder(index) {
    destroyOrderViewer();
    viewingOrderIndex = index;
    const order = orders[index];
    const modal = document.getElementById('viewModal');
    const body = document.getElementById('modalBody');
    const price = '₱' + safeNum(order.boatPrice || 0).toLocaleString();
    const remaining = '₱' + safeNum(displayBalance(order)).toLocaleString();

    const orderSchedule = window.parseContractSchedule ? window.parseContractSchedule(order) : null;
    let html = `
    <div class="view-grid">
        <div><strong>Customer</strong><p>${order.customerName || 'N/A'}</p></div>
        <div><strong>Email</strong><p>${order.customerEmail || 'N/A'}</p></div>
        <div><strong>Phone</strong><p>${order.customerPhone || profilePhoneMap[order.userId]?.phone || 'N/A'}</p></div>
        <div><strong>Address</strong><p>${order.customerAddress || (orderSchedule && orderSchedule.address) || 'N/A'}</p></div>
        <div><strong>Boat Name</strong><p>${order.boatName || 'N/A'}</p></div>
        <div><strong>Price</strong><p>${price}</p></div>
        <div><strong>Payment Method</strong><p>${order.paymentMethod || 'N/A'}</p></div>
        <div><strong>Remaining Balance</strong><p>${remaining}</p></div>
        <div><strong>Status</strong><p><span class="status ${getStatusClass(order.status)}">${order.status}</span></p></div>
        <div><strong>Progress</strong><p>${order.progress || 0}%</p></div>
        <div><strong>Phase</strong><p>${order.orderPhase || 'N/A'}</p></div>
        <div><strong>Build Type</strong><p>${order.buildType === 'custom' ? 'Custom Build' : 'Standard Build'}</p></div>
    </div>`;

    if (order.buildType === 'custom' && order.customConfig) {
        const previewSrc = window.boatImageFor(order);
        html += `
    <hr><h4 class="section-title purple"><i class="fa-solid fa-cube"></i> CUSTOM BOAT PREVIEW</h4>
    <div class="order-three-wrap">
        <div class="order-three-actions">
            <button type="button" onclick="showOrderPhoto()"><i class="fa-solid fa-image"></i> Photo</button>
            <button type="button" class="is-purple" onclick="showOrderThree()"><i class="fa-solid fa-cube"></i> 3D View</button>
            <button type="button" class="is-purple" onclick="openOrderThreeFullscreen()"><i class="fa-solid fa-expand"></i> Fullscreen</button>
        </div>
        <div class="order-three-stage">
            <img id="orderPreviewImg" class="order-three-img" src="${escapeHtml(previewSrc)}" alt="Custom Boat Preview" onerror="boatImageOnError(this)">
            <div id="orderThreeMount" class="order-three-mount"></div>
            <button id="orderPlayBtn" class="order-three-play" type="button" onclick="toggleOrderRotation()" style="display:none;">▶ Rotate 360°</button>
        </div>
    </div>`;
    }

    const parsedSchedule = window.parseContractSchedule(order);
    if (parsedSchedule) {
        html += '<hr><h4 class="section-title blue"><i class="fa-solid fa-calendar-check"></i> CONTRACT SIGNING</h4><div class="view-grid">';
        html += '<div class="full-width"><strong>Scheduled</strong><p>' + window.formatScheduleDateTime(parsedSchedule.date, parsedSchedule.time) + '</p></div>';
        html += '<div class="full-width"><strong>Location</strong><p>' + (parsedSchedule.location || 'N/A') + '</p></div>';
        if (parsedSchedule.notes) html += '<div class="full-width"><strong>Notes</strong><p>' + parsedSchedule.notes + '</p></div>';
        if (parsedSchedule.signature) html += '<div class="full-width"><strong>Client Digital Signature</strong><p class="signature-text">' + parsedSchedule.signature + '</p></div>';
        else if (order.signature) html += '<div class="full-width"><strong>Client Digital Signature</strong><p class="signature-text">' + order.signature + '</p></div>';
        if (order.adminSignature) html += '<div class="full-width"><strong>Company Representative Signature</strong><p class="signature-text">' + order.adminSignature + '</p></div>';
        html += '<div class="full-width"><strong>Contract Status</strong><p>' + (order.contractStatus || 'Pending') + '</p></div>';
        html += '</div>';
        html += '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px;">';
        html += '<a href="contract.html?orderId=' + encodeURIComponent(order.orderId) + '" class="approve-btn" style="text-decoration:none;display:inline-flex;align-items:center;gap:6px;"><i class="fa-solid fa-file-contract"></i> View Contract</a>';
        if (order.contractStatus !== 'Approved' && order.adminSignature) {
            html += '<button type="button" class="approve-btn" onclick="window.approveContract(' + Number(order.orderId) + ')"><i class="fa-solid fa-check"></i> Approve Contract</button>';
        }
        html += '</div>';
    }

    if (order.customConfig) {
        html += '<hr><h4 class="section-title purple"><i class="fa-solid fa-gear"></i> CUSTOM CONFIGURATION</h4><div class="view-grid">';
        html += '<div><strong>Length</strong><p>' + (order.customConfig.length || 'N/A') + 'm</p></div>';
        html += '<div><strong>Beam</strong><p>' + (order.customConfig.beam || order.customConfig.width || 'N/A') + 'm</p></div>';
        if (order.customConfig.items) {
            order.customConfig.items.forEach(i => {
                html += '<div><strong>' + i.name + '</strong><p>₱' + safeNum(i.amount).toLocaleString() + '</p></div>';
            });
        } else {
            html += '<div><strong>Engine</strong><p>₱' + safeNum(order.customConfig.engine).toLocaleString() + '</p></div>';
            if (order.customConfig.seats) html += '<div><strong>Seats</strong><p>' + order.customConfig.seats + '</p></div>';
            if (order.customConfig.led) html += '<div><strong>LED</strong><p>₱' + safeNum(order.customConfig.led).toLocaleString() + '</p></div>';
        }
        html += '<div><strong>Hull Color</strong><p>' + (order.customConfig.hullColorName || order.customConfig.color || 'N/A') + '</p></div>';
        if (order.customConfig.floorColorName || order.customConfig.deckColorName) {
            html += '<div><strong>Floor Color</strong><p>' + (order.customConfig.floorColorName || order.customConfig.deckColorName) + '</p></div>';
        }
        html += '<div><strong>Roof Color</strong><p>' + (order.customConfig.roofColorName || 'N/A') + '</p></div>';
        html += '<div><strong>Lower Hull Color</strong><p>' + (order.customConfig.lowerHullColorName || 'N/A') + '</p></div>';
        html += '<div><strong>Rail Color</strong><p>' + (order.customConfig.railColorName || 'N/A') + '</p></div>';
        if (order.customConfig.boatName) {
            html += '<div><strong>Boat Name</strong><p>' + order.customConfig.boatName + '</p></div>';
        }
        if (order.customConfig.flagType && order.customConfig.flagType !== 'none') {
            html += '<div><strong>Flag</strong><p>' + (order.customConfig.flagType === 'ph' ? 'Philippine Flag' : 'Custom Upload') + '</p></div>';
        }
        html += '</div>';
    }

    if (order.reviewFeedback) {
        html += '<hr><h4 class="section-title amber"><i class="fa-solid fa-pen"></i> REVIEW FEEDBACK</h4><div class="feedback-box">' + order.reviewFeedback + '</div>';
    }

    if (order.status === 'Cancelled' || order.status === 'Cancellation Requested') {
        html += '<hr><h4 class="section-title red"><i class="fa-solid fa-ban"></i> CANCELLATION DETAILS</h4><div class="view-grid">';
        html += '<div><strong>Reason</strong><p>' + (order.cancelReason || 'N/A') + '</p></div>';
        html += '<div><strong>Signed by</strong><p>' + (order.cancelSignature || 'N/A') + '</p></div>';
        if (order.cancelFee) html += '<div><strong>Cancellation Fee</strong><p>₱' + safeNum(order.cancelFee).toLocaleString() + '</p></div>';
        if (order.cancelPaidAt) html += '<div><strong>Fee Paid At</strong><p>' + new Date(order.cancelPaidAt).toLocaleString() + '</p></div>';
        if (order.cancelApprovedAt) html += '<div><strong>Cancelled At</strong><p>' + new Date(order.cancelApprovedAt).toLocaleString() + '</p></div>';
        if (order.cancelRejectFeedback) html += '<div class="full-width"><strong>Rejection Feedback</strong><div class="feedback-box success">' + order.cancelRejectFeedback + '</div></div>';
        html += '</div>';
    }

    body.innerHTML = html;
    modal.classList.add('show');
}

document.getElementById('closeModal').addEventListener('click', () => {
    destroyOrderViewer();
    viewingOrderIndex = -1;
    document.getElementById('viewModal').classList.remove('show');
});
document.getElementById('viewModal').addEventListener('click', (e) => {
    if (e.target === document.getElementById('viewModal')) {
        destroyOrderViewer();
        viewingOrderIndex = -1;
        document.getElementById('viewModal').classList.remove('show');
    }
});

async function updateProgress(index) {
    const order = orders[index];
    if (order.status !== 'Approved') {
        alert('Approve order first.');
        return;
    }
    const input = prompt('Enter progress percentage (0-100):', (order.progress || 0) + 10);
    if (input === null) return;
    let progress = parseInt(input);
    if (isNaN(progress) || progress < 0) { alert('Invalid value.'); return; }
    if (progress > 100) progress = 100;

    const gates = { 0: 0, 1: 40, 2: 75, 3: 100 };
    const maxProgress = gates[order.paymentStep || 0] || 0;
    if (progress > maxProgress) {
      const needed = maxProgress === 0 ? "Downpayment" : maxProgress === 40 ? "Mid-Construction Payment" : "Final Payment";
      alert("Cannot advance beyond " + maxProgress + "%. Complete " + needed + " first.");
      return;
    }
    if (progress >= 100 && Number(order.remainingBalance || 0) > 0) {
      alert("Order must be fully paid before completion.");
      return;
    }

    const oldProgress = order.progress;
    const oldStatus = order.status;
    order.progress = progress;
    if (progress >= 100) {
        order.status = 'Completed';
        order.orderPhase = 'Completed';
    } else if (progress >= 70) {
        order.orderPhase = 'Painting & Finishing';
    } else if (progress >= 45) {
        order.orderPhase = 'Interior Installation';
    } else if (progress >= 25) {
        order.orderPhase = 'Engine Assembly';
    } else {
        order.orderPhase = 'Hull Construction';
    }
    const updateData = { progress, orderPhase: order.orderPhase };
    if (progress >= 100) updateData.status = "Completed";
    const result = await handleDbError(
        supabase.from("boat_orders").update(updateData).eq("orderId", order.orderId),
        "Update progress"
    );
    if (result?.error) { order.progress = oldProgress; order.status = oldStatus; return; }
    if (order.status === "Completed" && oldStatus !== "Completed") {
      sendEmailNotification({ type: "status_changed", recipient: order.customerEmail, data: order });
    }
    renderOrders(getActiveFilter());
}

function updateSummary() {
    if (totalOrders) totalOrders.innerText = orders.length;
    if (pendingOrders) pendingOrders.innerText = orders.filter(o => o.status === 'Pending' || o.status === 'Pending Signing').length;
    if (approvedOrders) approvedOrders.innerText = orders.filter(o => o.status === 'Approved').length;
    if (completedOrders) completedOrders.innerText = orders.filter(o => o.status === 'Completed').length;
}

function getActiveFilter() {
    const active = document.querySelector('.filter-btn.active');
    return active ? active.innerText.trim() : 'All';
}

const filterButtons = document.querySelectorAll('.filter-btn');
filterButtons.forEach((button) => {
    button.addEventListener('click', () => {
        filterButtons.forEach((btn) => btn.classList.remove('active'));
        button.classList.add('active');
        const filter = button.innerText.trim();
        renderOrders(filter);
    });
});

window.approveOrder = approveOrder;
window.approveCancellation = approveCancellation;
window.rejectCancellation = rejectCancellation;
window.approveCustom = approveCustom;
window.requestRevision = requestRevision;
window.approveSchedule = approveSchedule;
window.rejectSchedule = rejectSchedule;
async function approveContract(orderId) {
    if (!confirm('Approve this contract? This confirms the signed contract has been reviewed.')) return;
    try {
        const { data: { session } } = await supabase.auth.getSession();
        const res = await fetch((API_BASE || '') + '/orders/' + encodeURIComponent(orderId) + '/contract-approve', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + (session?.access_token || '') }
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) { alert(body.error || 'Failed to approve contract'); return; }
        showToast('Contract approved.', 'success');
        const result = await handleDbError(
            supabase.from("boat_orders").select("*").order("createdAt", { ascending: false }),
            "Load orders"
        );
        orders = (result && !result.error ? result.data : []) || [];
        renderOrders(getActiveFilter());
        document.getElementById('viewModal').classList.remove('show');
    } catch (e) {
        alert('Failed to approve contract: ' + (e.message || e));
    }
}

window.approveContract = approveContract;
window.viewOrder = viewOrder;
window.updateProgress = updateProgress;

(async function init() {
    const session = await window.refreshValidSession();
    if (session) {
        const { data: profile } = await supabase.from("profiles").select("role").eq("id", session.user.id).maybeSingle();
        if (profile) window.currentRole = profile.role;
    }
    if (window.currentRole === 'manager') {
        const addBtns = document.querySelectorAll('.add-btn');
        addBtns.forEach(btn => { btn.style.display = 'none'; });
    }

    const result = await handleDbError(
        supabase.from("boat_orders").select("*").order("createdAt", { ascending: false }),
        "Load orders"
    );
    orders = (result && !result.error ? result.data : []) || [];

    const orderUserIds = [...new Set(orders.map(o => o.userId).filter(Boolean))];
    if (orderUserIds.length > 0) {
        const { data: profiles } = await supabase.from("profiles").select("id, phone").in("id", orderUserIds);
        if (profiles) {
            profiles.forEach(p => { profilePhoneMap[p.id] = p; });
        }
    }

    renderOrders('All');

    const channel = supabase.channel("dashorder-realtime");
    channel.on("postgres_changes",
        { event: "INSERT", schema: "public", table: "boat_orders" },
        (payload) => {
            const o = payload.new;
            orders.unshift(o);
            const currentFilter = getActiveFilter();
            renderOrders(currentFilter);
            showToast(`New order: ${o.boatName || "Boat"} from ${o.customerName || "Unknown"}`, "info");
            notifySound();
        }
    );
    channel.on("postgres_changes",
        { event: "UPDATE", schema: "public", table: "boat_orders" },
        (payload) => {
            const updated = payload.new;
            const idx = orders.findIndex(o => o.orderId === updated.orderId);
            if (idx !== -1) orders[idx] = updated;
            else orders.unshift(updated);
            const currentFilter = getActiveFilter();
            renderOrders(currentFilter);
        }
    );
    channel.on("postgres_changes",
        { event: "DELETE", schema: "public", table: "boat_orders" },
        (payload) => {
            const deletedId = payload.old.orderId;
            orders = orders.filter(o => o.orderId !== deletedId);
            const currentFilter = getActiveFilter();
            renderOrders(currentFilter);
        }
    );
    channel.subscribe();
})();
