import { supabase, handleDbError, sendEmailNotification, API_BASE, parseContractSchedule, formatScheduleDate, formatScheduleDateTime } from './supabase.js';
import { createBoatViewer } from './boatViewer.js';

window.handleLogout = async function () {
    await supabase.auth.signOut();
    localStorage.clear();
    sessionStorage.clear();
    window.location.href = "index.html";
};

// Session & role guard
(async () => {
  await window.requireRole(["admin", "manager"]);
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

let allApprovals = [];
let activeFilter = 'all';

function parseAmount(val) {
    if (typeof val === 'number') return val;
    if (!val) return 0;
    return parseFloat(String(val).replace(/[^0-9.-]/g, '')) || 0;
}

function formatCurrency(val) {
    return '₱' + parseAmount(val).toLocaleString('en-PH', { minimumFractionDigits: 0, maximumFractionDigits: 0 });
}

window.setApprovalFilter = function(filter, btn) {
    activeFilter = filter;
    document.querySelectorAll('#approvalFilters .filter-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    renderApprovals();
};

function updateFilterCounts() {
    const scheduleCount = allApprovals.filter(a => a.type === 'schedule').length;
    const paymentCount = allApprovals.filter(a => a.type === 'payment').length;
    const schedBtn = document.querySelector('[data-filter="schedule"]');
    const payBtn = document.querySelector('[data-filter="payment"]');
    const allBtn = document.querySelector('[data-filter="all"]');
    if (schedBtn) schedBtn.innerHTML = `<i class="fas fa-calendar-check"></i> Schedule (${scheduleCount})`;
    if (payBtn) payBtn.innerHTML = `<i class="fas fa-credit-card"></i> Payment (${paymentCount})`;
    if (allBtn) allBtn.innerHTML = `All Pending (${scheduleCount + paymentCount})`;
}

function renderApprovals() {
    destroyApprovalViewer();
    const container = document.getElementById('approvalsContainer');
    const emptyState = document.getElementById('emptyState');
    let filtered = allApprovals;
    if (activeFilter !== 'all') {
        filtered = allApprovals.filter(a => a.type === activeFilter);
    }

    if (filtered.length === 0) {
        container.innerHTML = '';
        emptyState.style.display = 'block';
        return;
    }
    emptyState.style.display = 'none';

    container.innerHTML = filtered.map((a, i) => {
        const realIndex = allApprovals.indexOf(a);
        if (a.type === 'schedule') return renderScheduleCard(a, realIndex);
        return renderPaymentCard(a, realIndex);
    }).join('');
}

/* =============================================
   CUSTOM BOAT — LIVE 3D PREVIEW
   ============================================= */

let approvalViewer = null;
let approvalViewerIndex = -1;

function destroyApprovalViewer() {
    if (window.closeThreeFullscreen) window.closeThreeFullscreen();
    if (!approvalViewer) return;
    try { approvalViewer.destroy(); } catch (e) { /* non-fatal */ }
    approvalViewer = null;
    approvalViewerIndex = -1;
}

function approvalColors(cfg = {}) {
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

function updateApprovalPlayBtn(idx, rotating) {
    const btn = document.getElementById(`approvalPlay-${idx}`);
    if (!btn) return;
    btn.textContent = rotating ? '⏸ Pause 360°' : '▶ Rotate 360°';
    btn.setAttribute('aria-pressed', rotating ? 'true' : 'false');
}

window.showApprovalPhoto = function (idx) {
    destroyApprovalViewer();
    const img = document.getElementById(`approvalPreview-${idx}`);
    const mount = document.getElementById(`approvalThree-${idx}`);
    const play = document.getElementById(`approvalPlay-${idx}`);
    if (mount) { mount.style.display = 'none'; mount.innerHTML = ''; }
    if (img) img.style.display = '';
    if (play) play.style.display = 'none';
};

window.showApprovalThree = async function (idx) {
    const approval = allApprovals[idx];
    if (!approval) return;

    const cfg = approval.data?.customConfig || {};
    const mount = document.getElementById(`approvalThree-${idx}`);
    const img = document.getElementById(`approvalPreview-${idx}`);
    const play = document.getElementById(`approvalPlay-${idx}`);
    if (!mount) return;

    destroyApprovalViewer();
    if (img) img.style.display = 'none';
    mount.style.display = 'block';
    mount.innerHTML = '';
    if (play) { play.style.display = 'block'; play.textContent = '▶ Rotate 360°'; }

    try {
        if (!mount.isConnected) return;
        approvalViewer = createBoatViewer(mount, {
            colors: approvalColors(cfg),
            dimensions: customConfigDimensions(cfg),
            background: 0xeef3f8,
            autoRotate: true,
            onAutoRotateChange: (rotating) => updateApprovalPlayBtn(idx, rotating),
        });
        applyCustomViewerDetails(approvalViewer, cfg);
        approvalViewerIndex = idx;
        updateApprovalPlayBtn(idx, approvalViewer.isAutoRotating());
    } catch (e) {
        console.error('[approvals] 3D viewer failed:', e);
        mount.innerHTML = '<div style="display:flex;align-items:center;justify-content:center;height:100%;font-size:12px;color:#b91c1c;">3D view unavailable.</div>';
    }
};

window.toggleApprovalRotation = function (idx) {
    if (!approvalViewer) return;
    updateApprovalPlayBtn(idx, approvalViewer.toggleAutoRotate());
};

window.openApprovalThreeFullscreen = async function (idx) {
    if (!approvalViewer || approvalViewerIndex !== idx) {
        await window.showApprovalThree(idx);
    }
    if (!approvalViewer) return;
    const mount = document.getElementById(`approvalThree-${idx}`);
    if (!mount) return;
    const cfg = allApprovals[idx]?.data?.customConfig || {};
    window.openThreeFullscreen({
        viewer: approvalViewer,
        mount,
        title: (cfg.boatName || 'Custom Boat') + ' — 3D Preview',
    });
};

function renderScheduleCard(a, idx) {
    const o = a.data;
    const schedule = parseContractSchedule(o);
    const scheduleDate = schedule ? formatScheduleDateTime(schedule.date, schedule.time) : 'Not set';
    const profilePhone = a.profilePhone || '';
    const phone = o.customerPhone || profilePhone || 'N/A';
    const isCustom = o.buildType === 'custom';
    const customConfig = o.customConfig;
    const ackResponses = o.ackResponses || [];
    const ackComments = o.ackComments || {};
    // New single-checklist format: { all: 'yes', date: ISO } — also covers
    // the custom-order flow via guidelineResponses / guidelineComments.
    const ackAll = (o.ackResponses && o.ackResponses.all === 'yes') ? o.ackResponses
        : (o.guidelineResponses && o.guidelineResponses.all === 'yes') ? o.guidelineResponses
        : null;
    const ackAllComment = (o.ackComments && o.ackComments.all) || (o.guidelineComments && o.guidelineComments.all) || '';
    const signature = schedule?.signature || o.signature || '';

    const ackLabels = [
        'I understand this is a custom-built boat and delivery timelines are estimates.',
        'I confirm the specifications and pricing discussed are accurate.',
        'I agree to the payment schedule and terms outlined.',
        'I acknowledge that delays may occur due to weather or supply issues.',
        'I understand the cancellation and refund policy.',
        'I confirm I have reviewed and agreed to the contract terms.'
    ];

    return `
    <div class="approval-card schedule-type">
        <div class="card-header">
            <div class="card-header-left">
                <div class="type-icon schedule"><i class="fas fa-calendar-check"></i></div>
                <div class="card-title">
                    <h3>${o.customerName || 'Unknown'}</h3>
                    <p>${o.orderId || ''} — ${o.boatName || 'N/A'}</p>
                </div>
            </div>
            <div style="display:flex;gap:8px;align-items:center;">
                <span class="type-badge schedule">Schedule</span>
                <span class="status-pill pending">Pending</span>
            </div>
        </div>

        <div class="card-details">
            <div class="detail-item"><h4>Boat Model</h4><p>${o.boatName || 'N/A'}</p></div>
            <div class="detail-item"><h4>Total Price</h4><p>${formatCurrency(o.boatPrice)}</p></div>
            <div class="detail-item"><h4>Payment Method</h4><p>${o.paymentMethod || 'N/A'}</p></div>
            <div class="detail-item"><h4>Build Type</h4><p>${isCustom ? 'Custom Build' : 'Standard Build'}</p></div>
        </div>

        <div class="payment-info" style="background:#EFFBF8;border-color:#A5E0D5;">
            <h4 style="color:#117061;"><i class="fas fa-user"></i> Customer Information</h4>
            <div class="payment-amounts resp-grid resp-grid--4" style="gap:8px;">
                <div class="pa-item">
                    <span class="label">Full Name</span>
                    <span class="value" style="font-size:13px;">${o.customerName || 'N/A'}</span>
                </div>
                <div class="pa-item">
                    <span class="label">Email</span>
                    <span class="value" style="font-size:13px;">${o.customerEmail || 'N/A'}</span>
                </div>
                <div class="pa-item">
                    <span class="label">Phone</span>
                    <span class="value" style="font-size:13px;">${phone}</span>
                </div>
                <div class="pa-item">
                    <span class="label">Address</span>
                    <span class="value" style="font-size:13px;">${o.customerAddress || schedule?.address || 'N/A'}</span>
                </div>
            </div>
        </div>

        <div class="schedule-info">
            <h4><i class="fas fa-calendar-alt"></i> Proposed Contract Signing</h4>
            <div class="schedule-grid">
                <div class="sg-item"><strong>Date:</strong> ${schedule ? formatScheduleDate(schedule.date) : 'Not set'}</div>
                <div class="sg-item"><strong>Time:</strong> ${schedule?.time || 'Not set'}</div>
                <div class="sg-item"><strong>Location:</strong> ${schedule?.location || 'Not set'}</div>
                <div class="sg-item"><strong>Address:</strong> ${o.customerAddress || schedule?.address || 'Not set'}</div>
                ${schedule?.notes ? `<div class="sg-item full-width"><strong>Notes:</strong> ${schedule.notes}</div>` : ''}
                ${signature ? `<div class="sg-item full-width"><strong>Signature:</strong> <span style="font-family:'Brush Script MT',cursive;font-size:18px;">${signature}</span></div>` : ''}
            </div>
        </div>

        ${ackAll ? `
        <div class="payment-info" style="background:#EFFBF8;border-color:#A5E0D5;">
            <h4 style="color:#117061;"><i class="fas fa-clipboard-check"></i> Acknowledgment</h4>
            <p style="font-size:13px;color:#117061;margin-top:8px;"><i class="fas fa-check-circle"></i> Customer acknowledged all items${ackAll.date ? ' — ' + new Date(ackAll.date).toLocaleString() : ''}.</p>
            ${ackAllComment ? `<p style="font-size:12px;color:#64748b;margin-top:6px;margin-left:22px;">"${ackAllComment}"</p>` : ''}
        </div>
        ` : (Array.isArray(ackResponses) && ackResponses.length > 0) ? `
        <div class="payment-info" style="background:#FBEBCF;border-color:#F5D49B;">
            <h4 style="color:#8A5A12;"><i class="fas fa-clipboard-check"></i> Acknowledgment Responses</h4>
            <div style="display:flex;flex-direction:column;gap:6px;margin-top:8px;">
                ${ackResponses.map((resp, i) => `
                    <div style="display:flex;align-items:center;gap:8px;font-size:12px;">
                        <span style="color:${resp === 'Yes' ? '#20A486' : '#b91c1c'};font-weight:700;min-width:28px;">${resp || '—'}</span>
                        <span style="color:#475569;">${ackLabels[i] || 'Question ' + (i + 1)}</span>
                        ${ackComments[i] ? `<span style="color:#94a3b8;margin-left:auto;">"${ackComments[i]}"</span>` : ''}
                    </div>
                `).join('')}
            </div>
        </div>
        ` : ''}

        ${isCustom && customConfig ? `
        <div class="payment-info" style="background:#E3EDF9;border-color:#C7D9EE;">
            <h4 style="color:#102A56;"><i class="fas fa-wand-magic-sparkles"></i> Custom Configuration</h4>
            ${customConfig.boatPreviewImage || customConfig.color ? `
            <div style="margin-top:8px;">
                <div style="display:flex;gap:8px;margin-bottom:8px;">
                    <button type="button" onclick="showApprovalPhoto(${idx})"
                        style="padding:6px 12px;border:1px solid #cbd5e1;border-radius:7px;background:#fff;color:#334155;font:600 11px Poppins,sans-serif;cursor:pointer;">
                        <i class="fas fa-image"></i> Photo
                    </button>
                    <button type="button" onclick="showApprovalThree(${idx})"
                        style="padding:6px 12px;border:1px solid #C7D9EE;border-radius:7px;background:#E3EDF9;color:#102A56;font:600 11px Poppins,sans-serif;cursor:pointer;">
                        <i class="fas fa-cube"></i> 3D View
                    </button>
                    <button type="button" onclick="openApprovalThreeFullscreen(${idx})"
                        style="padding:6px 12px;border:1px solid #C7D9EE;border-radius:7px;background:#E3EDF9;color:#102A56;font:600 11px Poppins,sans-serif;cursor:pointer;">
                        <i class="fas fa-expand"></i> Fullscreen
                    </button>
                </div>
                <div style="position:relative;min-height:260px;border-radius:10px;border:1px solid #C7D9EE;overflow:hidden;background:#EAF2FA;display:flex;align-items:center;justify-content:center;">
                    ${customConfig.boatPreviewImage ? `
                    <img id="approvalPreview-${idx}" src="${customConfig.boatPreviewImage}" alt="Custom Boat Preview"
                         onerror="boatImageOnError(this)"
                         style="max-width:100%;max-height:280px;object-fit:contain;" />` : `
                    <span id="approvalPreview-${idx}" style="font-size:12px;color:#64748b;">No saved photo - use 3D view</span>`}
                    <div id="approvalThree-${idx}" style="display:none;position:absolute;inset:0;"></div>
                    <button id="approvalPlay-${idx}" type="button" onclick="toggleApprovalRotation(${idx})"
                        style="display:none;position:absolute;right:10px;bottom:10px;z-index:3;padding:7px 12px;border:none;border-radius:999px;background:rgba(17,24,39,.82);color:#fff;font:600 11px Poppins,sans-serif;cursor:pointer;box-shadow:0 4px 12px rgba(0,0,0,.25);">
                        ▶ Rotate 360°
                    </button>
                </div>
            </div>` : ''}
            <div class="payment-amounts resp-grid resp-grid--3" style="gap:8px;">
                ${customConfig.length ? `<div class="pa-item"><span class="label">Length</span><span class="value" style="font-size:13px;">${customConfig.length}m</span></div>` : ''}
                ${(customConfig.beam || customConfig.width) ? `<div class="pa-item"><span class="label">Beam</span><span class="value" style="font-size:13px;">${customConfig.beam || customConfig.width}m</span></div>` : ''}
                ${customConfig.seats ? `<div class="pa-item"><span class="label">Seats</span><span class="value" style="font-size:13px;">${customConfig.seats}</span></div>` : ''}
                ${customConfig.engineName && customConfig.engineName !== 'None' ? `<div class="pa-item"><span class="label">Engine</span><span class="value" style="font-size:13px;">${customConfig.engineName}</span></div>` : ''}
                ${customConfig.ledName && customConfig.ledName !== 'None' ? `<div class="pa-item"><span class="label">LED</span><span class="value" style="font-size:13px;">${customConfig.ledName}</span></div>` : ''}
                ${customConfig.boatName ? `<div class="pa-item"><span class="label">Boat Name</span><span class="value" style="font-size:13px;">${customConfig.boatName}</span></div>` : ''}
                ${customConfig.flagType && customConfig.flagType !== 'none' ? `<div class="pa-item"><span class="label">Flag</span><span class="value" style="font-size:13px;">${customConfig.flagType === 'ph' ? 'Philippine Flag' : '<img src="' + customConfig.flagImage + '" alt="Custom flag" style="height:34px;border:1px solid #e2e8f0;border-radius:4px;vertical-align:middle;">'}</span></div>` : ''}
            </div>
            <div style="display:flex;gap:20px;margin-top:10px;flex-wrap:wrap;">
                ${customConfig.color ? `<div style="display:flex;align-items:center;gap:8px;font-size:13px;"><span style="display:inline-block;width:20px;height:20px;border-radius:50%;background:${customConfig.color};border:2px solid #d1d5db;flex-shrink:0;"></span><span><strong>Hull:</strong> ${customConfig.hullColorName || 'N/A'}</span></div>` : ''}
                ${(customConfig.floorColor || customConfig.deckColor) ? `<div style="display:flex;align-items:center;gap:8px;font-size:13px;"><span style="display:inline-block;width:20px;height:20px;border-radius:50%;background:${customConfig.floorColor || customConfig.deckColor};border:2px solid #d1d5db;flex-shrink:0;"></span><span><strong>Floor:</strong> ${customConfig.floorColorName || customConfig.deckColorName || 'N/A'}</span></div>` : ''}
                ${customConfig.roofColor ? `<div style="display:flex;align-items:center;gap:8px;font-size:13px;"><span style="display:inline-block;width:20px;height:20px;border-radius:50%;background:${customConfig.roofColor};border:2px solid #d1d5db;flex-shrink:0;"></span><span><strong>Roof:</strong> ${customConfig.roofColorName || 'N/A'}</span></div>` : ''}
                ${customConfig.lowerHullColor ? `<div style="display:flex;align-items:center;gap:8px;font-size:13px;"><span style="display:inline-block;width:20px;height:20px;border-radius:50%;background:${customConfig.lowerHullColor};border:2px solid #d1d5db;flex-shrink:0;"></span><span><strong>Lower Hull:</strong> ${customConfig.lowerHullColorName || 'N/A'}</span></div>` : ''}
                ${customConfig.railColor ? `<div style="display:flex;align-items:center;gap:8px;font-size:13px;"><span style="display:inline-block;width:20px;height:20px;border-radius:50%;background:${customConfig.railColor};border:2px solid #d1d5db;flex-shrink:0;"></span><span><strong>Rail:</strong> ${customConfig.railColorName || 'N/A'}</span></div>` : ''}
            </div>
            ${customConfig.items && customConfig.items.length > 0 ? `
            <div style="margin-top:10px;display:flex;flex-direction:column;gap:4px;padding-top:10px;border-top:1px solid #C7D9EE;">
                <div style="font-size:11px;font-weight:700;color:#102A56;text-transform:uppercase;margin-bottom:2px;">Price Breakdown</div>
                ${customConfig.items.map(i => `<div style="font-size:12px;color:#475569;display:flex;justify-content:space-between;"><span>${i.name}</span><span>₱${Number(i.amount || 0).toLocaleString()}</span></div>`).join('')}
                ${customConfig.totalPrice ? `<div style="font-size:13px;font-weight:800;color:#102A56;display:flex;justify-content:space-between;margin-top:4px;padding-top:4px;border-top:1px solid #C7D9EE;"><span>Total</span><span>${customConfig.totalPrice}</span></div>` : ''}
            </div>` : ''}
        </div>
        ` : ''}

        <div class="card-actions">
            <button class="approve-btn" onclick="approveScheduleApproval(${idx})">
                <i class="fas fa-check"></i> Approve Schedule
            </button>
            <button class="reject-btn" onclick="rejectScheduleApproval(${idx})">
                <i class="fas fa-times"></i> Reject Schedule
            </button>
        </div>
    </div>`;
}

function renderPaymentCard(a, idx) {
    const p = a.data;
    const o = a.order || {};
    const boatPrice = parseAmount(o.boatPrice);
    const amountPaid = parseAmount(p.amount);
    const remaining = /reject|cancel/i.test(String(o.status || "")) ? 0 : parseAmount(o.remainingBalance);
    const isFullPayment = (o.paymentMethod || '').toLowerCase() === 'full payment';
    const currentStep = o.paymentStep || 0;
    const totalSteps = isFullPayment ? 1 : 3;
    const phaseLabel = isFullPayment ? 'Full Payment' : (p.phase || ('Phase ' + (currentStep + 1)));
    const profilePhone = a.profilePhone || '';
    const phone = o.customerPhone || profilePhone || 'N/A';

    return `
    <div class="approval-card payment-type">
        <div class="card-header">
            <div class="card-header-left">
                <div class="type-icon payment"><i class="fas fa-credit-card"></i></div>
                <div class="card-title">
                    <h3>${p.customerName || o.customerName || 'Unknown'}</h3>
                    <p>${o.boatName || 'N/A'} — ${p.orderId || o.orderId || ''}</p>
                    <p style="font-size:11px;color:#64748b;margin-top:2px;"><i class="fas fa-phone"></i> ${phone}</p>
                </div>
            </div>
            <div style="display:flex;gap:8px;align-items:center;">
                <span class="type-badge payment">Payment</span>
                <span class="status-pill pending">Pending</span>
            </div>
        </div>

        <div class="card-details">
            <div class="detail-item"><h4>Boat Model</h4><p>${o.boatName || 'N/A'}</p></div>
            <div class="detail-item"><h4>Total Price</h4><p>${formatCurrency(boatPrice)}</p></div>
            <div class="detail-item"><h4>Payment Method</h4><p>${o.paymentMethod || 'N/A'}</p></div>
            <div class="detail-item"><h4>Remaining</h4><p>${formatCurrency(remaining)}</p></div>
        </div>

        <div class="payment-info">
            <h4><i class="fas fa-money-bill-wave"></i> Payment Details</h4>
            <div class="payment-amounts">
                <div class="pa-item">
                    <span class="label">Amount Submitted</span>
                    <span class="value highlight">${formatCurrency(amountPaid)}</span>
                </div>
                <div class="pa-item">
                    <span class="label">Phase</span>
                    <span class="value">${phaseLabel}</span>
                </div>
                <div class="pa-item">
                    <span class="label">Remaining</span>
                    <span class="value">${formatCurrency(remaining)}</span>
                </div>
            </div>
        </div>

        <div class="payment-info" style="background:#EFFBF8;border-color:#A5E0D5;">
            <h4 style="color:#117061;"><i class="fas fa-university"></i> Transaction Info</h4>
            <div class="payment-amounts">
                <div class="pa-item">
                    <span class="label">Bank</span>
                    <span class="value" style="font-size:13px;">${p.bank || 'N/A'}</span>
                </div>
                <div class="pa-item">
                    <span class="label">Reference #</span>
                    <span class="value" style="font-size:13px;">${p.reference || 'N/A'}</span>
                </div>
                <div class="pa-item">
                    <span class="label">Account Name</span>
                    <span class="value" style="font-size:13px;">${p.accountName || 'N/A'}</span>
                </div>
            </div>
            <div style="margin-top:8px;font-size:12px;color:#64748b;">
                ${p.accountNumber ? `<span><strong>Account #:</strong> ${p.accountNumber}</span>` : ''}
                ${p.submittedDate || p.createdAt ? `<span style="margin-left:12px;"><strong>Submitted:</strong> ${new Date(p.submittedDate || p.createdAt).toLocaleString('en-PH')}</span>` : ''}
            </div>
        </div>

        ${(p.proofImage || p.paymentProof) ? `
        <div class="payment-info" style="background:#FBEBCF;border-color:#F5D49B;">
            <h4 style="color:#8A5A12;"><i class="fas fa-image"></i> Proof of Payment</h4>
            <div style="margin-top:8px;text-align:center;">
                <img src="${p.proofImage || p.paymentProof}" alt="Proof of Payment" 
                     style="max-width:100%;max-height:320px;border-radius:12px;border:2px solid #F5D49B;cursor:pointer;object-fit:contain;"
                     onclick="window.open('${p.proofImage || p.paymentProof}', '_blank')" />
            </div>
        </div>
        ` : ''}

        <div class="card-actions">
            <button class="approve-btn" onclick="approvePaymentApproval(${idx})">
                <i class="fas fa-check"></i> Approve Payment
            </button>
            <button class="reject-btn" onclick="rejectPaymentApproval(${idx})">
                <i class="fas fa-times"></i> Reject Payment
            </button>
        </div>
    </div>`;
}

async function loadData() {
    const container = document.getElementById('approvalsContainer');
    allApprovals = [];

    // 1. Fetch orders with Pending Signing status (schedule needs approval)
    const { data: pendingOrders, error: ordErr } = await handleDbError(
        supabase.from('boat_orders').select('*').in('status', ['Pending Signing', 'Pending']),
        'Fetch pending orders'
    );

    // 2. Fetch custom orders with "Approved" status and "Custom Design Approved" phase (schedule needs admin review)
    const { data: customDesignApproved, error: custErr } = await handleDbError(
        supabase.from('boat_orders').select('*').eq('status', 'Approved').eq('orderPhase', 'Custom Design Approved'),
        'Fetch custom design approved orders'
    );

    const allScheduleOrders = [
        ...(pendingOrders || []),
        ...(customDesignApproved || [])
    ];

    // 2. Fetch pending payments
    const { data: pendingPayments, error: payErr } = await handleDbError(
        supabase.from('dashboard_payments').select('*').eq('status', 'Pending'),
        'Fetch pending payments'
    );

    let orderMap = {};
    if (!payErr && pendingPayments && pendingPayments.length > 0) {
        // Fetch related orders for each payment
        const orderIds = [...new Set(pendingPayments.map(p => p.orderId).filter(Boolean))];
        if (orderIds.length > 0) {
            const { data: relatedOrders } = await supabase.from('boat_orders').select('*').in('orderId', orderIds);
            if (relatedOrders) {
                relatedOrders.forEach(o => { orderMap[o.orderId] = o; });
            }
        }
    }

    // Fetch profiles for phone numbers (both schedule + payment orders)
    const allOrderUsers = [
        ...allScheduleOrders.map(o => o.userId),
        ...Object.values(orderMap).map(o => o.userId)
    ];
    const userIds = [...new Set(allOrderUsers.filter(Boolean))];
    let profileMap = {};
    if (userIds.length > 0) {
        const { data: profiles } = await supabase.from('profiles').select('id, phone').in('id', userIds);
        if (profiles) {
            profiles.forEach(p => { profileMap[p.id] = p; });
        }
    }

    if ((!ordErr && pendingOrders) || (!custErr && customDesignApproved)) {
        for (const o of allScheduleOrders) {
            allApprovals.push({ type: 'schedule', data: o, id: o.orderId, profilePhone: profileMap[o.userId]?.phone || '' });
        }
    }

    if (!payErr && pendingPayments && pendingPayments.length > 0) {
        for (const p of pendingPayments) {
            const order = orderMap[p.orderId] || {};
            allApprovals.push({ type: 'payment', data: p, order, id: p.id, profilePhone: profileMap[order.userId]?.phone || '' });
        }
    }

    updateFilterCounts();
    renderApprovals();
}

// Schedule Approval
window.approveScheduleApproval = async function(idx) {
    const a = allApprovals[idx];
    if (!a || a.type !== 'schedule') return;
    if (!confirm('Approve this contract signing schedule? The customer will be notified and can proceed to payment.')) return;

    const order = a.data;
    const result = await handleDbError(
        supabase.from('boat_orders').update({
            status: 'Approved',
            progress: 0,
            orderPhase: 'Contract Signed - Awaiting Payment'
        }).eq('orderId', order.orderId),
        'Approve schedule'
    );

    if (result?.error) return;

    sendEmailNotification({ type: 'status_changed', recipient: order.customerEmail, data: order });
    showToast('Schedule approved! Use Create Team in the Boat Progress page.', 'success');
    loadData();
};

window.rejectScheduleApproval = async function(idx) {
    const a = allApprovals[idx];
    if (!a || a.type !== 'schedule') return;
    const reason = prompt('Enter reason for rejecting the schedule:');
    if (reason === null) return;
    if (!reason.trim()) { alert('Please provide a reason.'); return; }

    const order = a.data;
    order.remainingBalance = 0;
    const result = await handleDbError(
        supabase.from('boat_orders').update({
            status: 'Schedule Rejected',
            orderPhase: 'Schedule Rejected',
            reviewFeedback: reason.trim(),
            remainingBalance: 0
        }).eq('orderId', order.orderId),
        'Reject schedule'
    );

    if (result?.error) return;

    sendEmailNotification({ type: 'status_changed', recipient: order.customerEmail, data: order });
    await notifyOrderStatus(order, 'Schedule Rejected', reason);
    showToast('Schedule rejected. Customer has been notified.', 'info');
    loadData();
};

// Payment Approval
window.assignTeamForOrder = async function(orderId) {
    try {
        const { data: { session } } = await supabase.auth.getSession();
        const token = session?.access_token;
        const res = await fetch(API_BASE + "/workers/assign-team/" + orderId, {
            method: "POST",
            headers: { "Content-Type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}) }
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) return { ok: false, msg: data?.error || "Team assignment failed" };
        return { ok: true, count: data?.count || 0, workers: data?.workers || 0, required: data?.required || 0, skipped: data?.skipped || [] };
    } catch (e) {
        console.error("Assign team failed:", e);
        return { ok: false, msg: e?.message || "Team assignment failed" };
    }
};

window.approvePaymentApproval = async function(idx) {
    const a = allApprovals[idx];
    if (!a || a.type !== 'payment') return;
    if (!confirm('Approve this payment?')) return;

    const payment = a.data;

    // Update payment status
    const result = await handleDbError(
        supabase.from('dashboard_payments').update({ status: 'Approved' }).eq('id', payment.id),
        'Approve payment'
    );

    if (result?.error) return;

    // Re-fetch order fresh from DB (like dashpayment.js does)
    const ordersRes = await supabase.from('boat_orders').select('*').eq('orderId', payment.orderId);
    if (ordersRes.error || !ordersRes.data || ordersRes.data.length === 0) {
        showToast('Payment approved but order not found. Skipping order update.', 'info');
        loadData();
        return;
    }
    const order = ordersRes.data[0];
    const currentStep = order.paymentStep || 0;
    const cleanPrice = parseAmount(order.boatPrice);
    const isFullPayment = (order.paymentMethod || '').toLowerCase() === 'full payment';
    // Full payment settles the whole contract at once — jump straight to step 3
    // (gate 100%) instead of stopping at step 1 (gate 40%).
    const nextStep = isFullPayment ? 3 : currentStep + 1;
    const phaseAmounts = isFullPayment ? [cleanPrice, 0, 0] : [cleanPrice * 0.30, cleanPrice * 0.40, cleanPrice * 0.30];
    let paidSoFar = phaseAmounts.slice(0, nextStep).reduce((a, b) => a + b, 0);

    const newRemaining = Math.max(0, cleanPrice - paidSoFar);
    const oldHistory = Array.isArray(order.paymentHistory) ? order.paymentHistory : [];
    const paymentHistory = [...oldHistory, {
        phase: isFullPayment ? 'Full Payment' : (payment.phase || ('Phase ' + (currentStep + 1))),
        amount: parseAmount(payment.amount),
        date: new Date().toISOString(),
        status: 'Approved',
        reference: payment.reference || '',
        bank: payment.bank || ''
    }];

    const updateData = {
        paymentStep: nextStep,
        remainingBalance: newRemaining,
        paymentHistory: paymentHistory
    };

    if (currentStep === 0) {
        updateData.progress = 10;
        updateData.orderPhase = 'Boat Construction Started';
    }

    console.log('[APPROVE] Updating order:', order.orderId, 'data:', JSON.stringify(updateData));

    const updateResult = await handleDbError(
        supabase.from('boat_orders').update(updateData).eq('orderId', order.orderId),
        'Update order payment'
    );

    console.log('[APPROVE] Update result:', updateResult);

    if (currentStep === 0) {
        const teamRes = await window.assignTeamForOrder(order.orderId);
        if (teamRes.ok) {
            const skippedBusy = (teamRes.skipped || []).length;
            if (teamRes.count === 0 && skippedBusy) {
                showToast('Payment approved. No assignments created — ' + skippedBusy + ' specialty(ies) had no available worker. Use Create Team in Boat Progress.', 'warning');
            } else {
                showToast('Payment approved. Build team created (' + (teamRes.workers || 0) + ' of ' + (teamRes.required || 0) + ' required workers).' + (skippedBusy ? ' ' + skippedBusy + ' specialty(ies) short (not enough available workers).' : ''), 'success');
            }
        } else {
            showToast('Payment approved, but team was not created: ' + teamRes.msg + ' Use Create Team in Boat Progress.', 'warning');
        }
    }

    sendEmailNotification({ type: 'payment_approved', recipient: payment.customerEmail || order.customerEmail, data: payment });
    showToast('Payment approved successfully!', 'success');
    loadData();
};

window.rejectPaymentApproval = async function(idx) {
    const a = allApprovals[idx];
    if (!a || a.type !== 'payment') return;
    const reason = prompt('Enter reason for rejecting this payment:');
    if (reason === null) return;
    if (!reason.trim()) { alert('Please provide a reason.'); return; }

    const payment = a.data;
    const trimmedReason = reason.trim();

    // Try saving with rejectionReason; if the column doesn't exist yet, retry with status only.
    let result = await supabase.from('dashboard_payments').update({
        status: 'Rejected',
        rejectionReason: trimmedReason
    }).eq('id', payment.id);

    if (result?.error && /rejectionReason|column/i.test(result.error.message || "")) {
        console.warn('[RejectPayment] rejectionReason column missing, retrying status-only:', result.error.message);
        result = await handleDbError(
            supabase.from('dashboard_payments').update({ status: 'Rejected' }).eq('id', payment.id),
            'Reject payment'
        );
    } else if (result?.error) {
        result = await handleDbError(Promise.resolve(result), 'Reject payment');
    }

    if (result?.error) return;

    payment.rejectionReason = trimmedReason;
    sendEmailNotification({ type: 'payment_rejected', recipient: payment.customerEmail || a.order?.customerEmail, data: { ...payment, rejectionReason: trimmedReason } });
    if (a.order) {
        await notifyOrderStatus(a.order, 'Rejected', reason, { title: 'Payment Rejected', type: 'rejection' });
    }
    showToast('Payment rejected. Customer has been notified.', 'info');
    loadData();
};

// Modal
window.closeModal = function() {
    document.getElementById('approvalModal').classList.remove('show');
};

document.addEventListener('DOMContentLoaded', loadData);
